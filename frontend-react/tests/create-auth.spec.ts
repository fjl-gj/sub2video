import { expect, test, type Locator, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { fillPrompt, mockApi } from './fixtures'

async function expectUnifiedUiFont(page: Page, controls: Locator[]) {
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready
    const sample = 'Sub2Video 768P'
    const faces = await document.fonts.load('500 14px "Geist"', sample)
    return faces.length > 0 && faces.every(face => face.status === 'loaded') &&
      document.fonts.check('500 14px "Geist"', sample)
  })
  expect(loaded).toBe(true)
  const family = await page.locator('body').evaluate(element => getComputedStyle(element).fontFamily)
  expect(family.split(',')[0].replace(/["']/g, '').trim()).toBe('Geist')
  expect(await page.locator('body').evaluate(element => getComputedStyle(element).fontSynthesis)).toBe('none')
  for (const control of controls) {
    await expect(control).toBeVisible()
    expect(await control.evaluate(element => getComputedStyle(element).fontFamily)).toBe(family)
  }
}

test('real catalog mode names fit inside the mobile mode controls', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/v1/client/create/catalog', route => route.fulfill({ json: {
    modes: [
      { id: 'mode_text', inputType: 'text', name: '文生视频', description: '', enabled: true },
      { id: 'mode_first_last', inputType: 'first_last', name: '首尾帧生成视频', description: '', enabled: true },
      { id: 'mode_multi', inputType: 'multi_image', name: '多图生成视频', description: '', enabled: true },
    ], carriers: [], models: [],
  } }))
  await page.goto('/app/create')
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expectUnifiedUiFont(page, [
    page.getByRole('heading', { name: '视频创作', exact: true }),
    page.getByLabel('画面描述', { exact: true }),
    page.getByRole('tab').first(),
  ])
  const contained = await page.getByRole('tab').evaluateAll(tabs => tabs.every(tab => {
    const bounds = tab.getBoundingClientRect()
    return [...tab.children].filter(child => child.getClientRects().length > 0).every(child => { const box = child.getBoundingClientRect(); return box.left >= bounds.left && box.right <= bounds.right })
  }))
  expect(contained).toBe(true)
})

test('visual creation workspace', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await expect(
    page.getByRole('heading', { name: '视频创作', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: '创作偏好', exact: true }),
  ).toContainText('6 秒')
  await expect(page.locator('.creation-footnote, .creation-shortcuts')).toHaveCount(0)
  await expect(page).toHaveScreenshot('client-create.png', {
    fullPage: true,
    animations: 'disabled',
  })
})

test('visual login', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.goto('/auth/login')
  await expect(
    page.getByRole('heading', { name: '登录' }),
  ).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) >= 1024) {
    const artwork = page.getByRole('complementary', { name: '创作影像展示' }).locator('img')
    await expect(artwork).toHaveCount(1)
    await artwork.evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())))
  }
  await expect(page).toHaveScreenshot('login.png', {
    fullPage: true,
    animations: 'disabled',
  })
})

test('visual creation preferences', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  const preferences = page.getByRole('button', { name: '创作偏好', exact: true, includeHidden: true })
  await expect(preferences).toBeEnabled()
  await expect(page.getByRole('combobox', { name: '视频项目', exact: true })).toContainText('我的第一部短片')
  await page.evaluate(() => document.fonts.ready)
  const workspace = page.locator('.workspace-scroll')
  await workspace.evaluate(element => element.scrollTo({ top: 0, left: 0, behavior: 'instant' }))
  await expect.poll(() => workspace.evaluate(element => element.scrollTop)).toBe(0)
  await expect(preferences).toBeInViewport({ ratio: 1 })
  const anchor = await preferences.boundingBox()
  await preferences.click()
  expect(await workspace.evaluate(element => element.scrollTop)).toBe(0)
  expect((await preferences.boundingBox())!.y).toBeCloseTo(anchor!.y, 1)
  await expect(page.getByRole('combobox', { name: '时长', exact: true })).toContainText('6 秒')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page).toHaveScreenshot('client-create-preferences.png', { fullPage: false, animations: 'disabled' })
})

test('visual prompt template preview', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await page.getByRole('button', { name: '查看模板 首尾之间', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('构图示意')
  const bounds = await dialog.boundingBox()
  const viewport = page.viewportSize()!
  expect(bounds?.x).toBeGreaterThanOrEqual(8)
  expect(bounds?.y).toBeGreaterThanOrEqual(8)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width - 8)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 8)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  // Isolate this component from the gallery's automatic background scrolling.
  // The page and real overlay are covered by the other workspace snapshots.
  await expect(dialog).toHaveScreenshot('client-create-template.png', {
    animations: 'disabled',
    stylePath: fileURLToPath(new URL('./template-snapshot.css', import.meta.url)),
  })
})

for (const [requested, destination, pageTitle] of [
  ['/app/wallet', '/app/wallet', '钱包'],
  ['/admin/customers', '/app/create', '视频创作'],
  ['/app/../admin/customers', '/app/create', '视频创作'],
] as const) {
  test(`client login requires consent and keeps only its own destination ${requested}`, async ({ page }) => {
    await mockApi(page, { anonymous: true })
    await page.goto(requested === '/app/wallet' ? requested : `/auth/login?${new URLSearchParams({ redirect: requested })}`)
    await expect(page).toHaveURL(url => url.pathname === '/auth/login' && url.searchParams.get('redirect') === requested)
    const heading = page.getByRole('heading', { name: '登录', exact: true })
    const submit = page.getByRole('button', { name: '登录', exact: true })
    await expect(heading).toBeVisible()
    await expectUnifiedUiFont(page, [
      heading,
      page.getByLabel('邮箱', { exact: true }),
      page.getByLabel('密码', { exact: true }),
      submit,
    ])
    await page.getByLabel('邮箱', { exact: true }).fill('creator@example.test')
    await page.getByLabel('密码', { exact: true }).fill('Fixture123!')
    await expect(submit).toBeDisabled()
    await page.getByRole('checkbox').check()
    await submit.click()
    await expect(page).toHaveURL(url => url.pathname === destination && !url.search)
    await expect(page.getByRole('heading', { name: pageTitle, exact: true })).toBeVisible()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('s2v_admin_auth_session') || '{}').accessToken || '')).toBe('')
  })
}

test('creation estimates without charging and requires final confirmation', async ({
  page,
}) => {
  await mockApi(page)
  let writes = 0
  await page.route(/\/api\/v1\/client\/tasks$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    writes++
    const payload = route.request().postDataJSON()
    expect(payload).toMatchObject({
      modeId: 'mode_text',
      durationSec: 6,
      resolution: '768p',
      prompt: '清晨的海岸，镜头缓缓推进。',
    })
    expect(payload).not.toHaveProperty('price')
    expect(payload).not.toHaveProperty('supplierId')
    expect(route.request().headers()['idempotency-key']).toBeTruthy()
    await route.fulfill({
      status: 201,
      json: { task: { id: 'tsk_1' }, wallet: { balance: 255.82 } },
    })
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '清晨的海岸，镜头缓缓推进。')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByText('¥ 0.18', { exact: true })).toBeVisible()
  expect(writes).toBe(0)
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(writes).toBe(0)
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(writes).toBe(1)
})

test('a lost response replays the exact persisted payload and idempotency key', async ({
  page,
}) => {
  await mockApi(page)
  const writes: { body: string | null; key: string }[] = []
  await page.route(/\/api\/v1\/client\/tasks$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    writes.push({
      body: route.request().postData(),
      key: route.request().headers()['idempotency-key'],
    })
    if (writes.length === 1) await route.abort('failed')
    else
      await route.fulfill({
        json: { task: { id: 'tsk_1' }, idempotentReplay: true },
      })
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '原始镜头描述')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(
    page.getByRole('button', { name: '生成视频', exact: true }),
  ).toBeEnabled()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page.getByText('有一笔提交需要核对')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: '核对原请求' })).toBeVisible()
  await fillPrompt(page, '画面描述', '修改后的描述不能替换原始请求')
  await page.getByRole('button', { name: '核对原请求' }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
})

test('first and last frames remain local until confirmation and submit owned uploaded IDs', async ({
  page,
}) => {
  await mockApi(page)
  let uploads = 0
  let submitted = false
  await page.route('**/api/v1/client/uploads', async (route) => {
    uploads++
    await route.fulfill({
      status: 201,
      json: { id: `upl_${uploads}`, fileName: 'frame.png' },
    })
  })
  await page.route(/\/api\/v1\/client\/tasks$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    expect(route.request().postDataJSON().sourceMeta).toEqual({
      first: { type: 'upload', id: 'upl_1' },
      last: { type: 'upload', id: 'upl_2' },
    })
    submitted = true
    await route.fulfill({ status: 201, json: { task: { id: 'tsk_1' } } })
  })
  await page.goto('/app/create')
  await page.getByRole('tab', { name: '首尾帧', exact: true }).click()
  await fillPrompt(page, '画面描述', '从清晨到日落的同一海岸')
  await expect(
    page.getByRole('button', { name: '预估费用', exact: true }),
  ).toBeDisabled()
  const image = {
    name: 'frame.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6sV0AAAAASUVORK5CYII=',
      'base64',
    ),
  }
  await page.getByLabel('首帧图片', { exact: true }).setInputFiles(image)
  await page.getByLabel('尾帧图片', { exact: true }).setInputFiles(image)
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(
    page.getByRole('button', { name: '生成视频', exact: true }),
  ).toBeEnabled()
  expect(uploads).toBe(0)
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(uploads).toBe(2)
  expect(submitted).toBe(true)
})

test('unavailable estimates cannot submit and do not fake a price', async ({
  page,
}) => {
  await mockApi(page)
  await page.route('**/api/v1/client/tasks/estimate', (route) =>
    route.fulfill({
      status: 503,
      json: {
        code: 'STORAGE_UNAVAILABLE',
        message: '对象存储暂不可用，请稍后重试',
      },
    }),
  )
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '一次没有可用供给的镜头')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(
    page.getByRole('alert').filter({ hasText: '对象存储暂不可用' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: '生成视频', exact: true }),
  ).toBeDisabled()
})

test('changing generation parameters invalidates the displayed estimate', async ({
  page,
}) => {
  await mockApi(page)
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '云层间的阳光')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(
    page.getByRole('button', { name: '生成视频', exact: true }),
  ).toBeEnabled()
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  await page.getByRole('combobox', { name: '时长', exact: true }).click()
  await page.getByRole('option', { name: '10 秒', exact: true }).click()
  await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await expect(
    page.getByRole('button', { name: '生成视频', exact: true }),
  ).toBeDisabled()
})

test('a malformed success response retains the original pending request', async ({
  page,
}) => {
  await mockApi(page)
  const requests: string[] = []
  await page.route(/\/api\/v1\/client\/tasks$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    requests.push(route.request().headers()['idempotency-key'])
    await route.fulfill({
      json:
        requests.length === 1 ? { status: 'ok' } : { task: { id: 'tsk_1' } },
    })
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '保持原始提交记录')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(
    page.getByText('生成服务未返回有效任务编号，请使用原请求核对结果。'),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: '生成视频', exact: true }),
  ).toBeDisabled()
  await page.getByRole('button', { name: '核对原请求' }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(requests).toHaveLength(2)
  expect(requests[0]).toBe(requests[1])
})

test('authorization refusal during recovery cannot discard a possibly accepted request', async ({
  page,
}) => {
  await mockApi(page)
  const requests: { body: string | null; key: string }[] = []
  await page.route(/\/api\/v1\/client\/tasks$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    requests.push({
      body: route.request().postData(),
      key: route.request().headers()['idempotency-key'],
    })
    if (requests.length === 1) return route.abort('failed')
    if (requests.length === 2)
      return route.fulfill({
        status: 403,
        json: { code: 'FORBIDDEN', message: '当前账号暂不能核对' },
      })
    return route.fulfill({
      json: { task: { id: 'tsk_1' }, idempotentReplay: true },
    })
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '需要核对的原始描述')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await page.getByRole('button', { name: '核对原请求' }).click()
  await expect(page.getByText('当前账号暂不能核对')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '核对原请求' }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(requests).toHaveLength(3)
  expect(requests[1]).toEqual(requests[0])
  expect(requests[2]).toEqual(requests[0])
})

test('leaving immediately after editing flushes the latest draft', async ({
  page,
}) => {
  await mockApi(page)
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '离开前最后输入的镜头描述')
  if ((page.viewportSize()?.width ?? 1440) < 768) await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  await page.getByRole('link', { name: '任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks$/)
  await page.goto('/app/create')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(
    '离开前最后输入的镜头描述',
  )
})

test('two open tabs cannot overwrite an unresolved task submission', async ({
  page,
  context,
}) => {
  await mockApi(page)
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '两个标签页中的同一个镜头')
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem('s2v.react-draft-revision.usr_fixture'),
      ),
    )
    .toBeTruthy()
  const other = await context.newPage()
  await mockApi(other)
  let writes = 0
  const intercept = async (target: typeof page) =>
    target.route(/\/api\/v1\/client\/tasks$/, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      writes++
      await new Promise((resolve) => setTimeout(resolve, 500))
      await route.fulfill({ json: { task: { id: 'tsk_1' } } })
    })
  await intercept(page)
  await intercept(other)
  await other.goto('/app/create')
  await expect(other.getByLabel('画面描述', { exact: true })).toHaveValue(
    '两个标签页中的同一个镜头',
  )
  for (const target of [page, other]) {
    await target.getByRole('button', { name: '预估费用', exact: true }).click()
    await target.getByRole('button', { name: '生成视频', exact: true }).click()
  }
  const confirmations = await Promise.allSettled([
    page.getByRole('button', { name: '确认并生成', exact: true }).click({ timeout: 2000 }),
    other.getByRole('button', { name: '确认并生成', exact: true }).click({ timeout: 2000 }),
  ])
  expect(confirmations.some(result => result.status === 'fulfilled')).toBe(true)
  await expect.poll(() => writes).toBe(1)
  await expect
    .poll(async () =>
      [page.url(), other.url()].some((url) => url.endsWith('/app/tasks/tsk_1')),
    )
    .toBe(true)
  expect(writes).toBe(1)
  const remainingEditor = [page, other].find(target => !target.url().endsWith('/app/tasks/tsk_1'))
  if (remainingEditor) {
    await expect(remainingEditor.getByRole('dialog')).toHaveCount(0)
    await expect(remainingEditor.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  }
  await other.close()
})

test('a draft changed in another tab blocks an already open generation confirmation', async ({ page, context }) => {
  await mockApi(page)
  let writes = 0
  await page.route(/\/api\/v1\/client\/tasks$/, route => {
    if (route.request().method() === 'POST') writes++
    return route.fallback()
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '准备确认的原始草稿')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('s2v.react-draft-revision.usr_fixture'))).toBeTruthy()
  const other = await context.newPage()
  await mockApi(other)
  try {
    await other.goto('/app/create')
    await expect(other.getByLabel('画面描述', { exact: true })).toHaveValue('准备确认的原始草稿')
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await page.getByRole('button', { name: '生成视频', exact: true }).click()
    await expect(page.getByRole('button', { name: '确认并生成' })).toBeEnabled()
    await fillPrompt(other, '画面描述', '另一页已经保存的新草稿')
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('草稿已在其他页面更新')
    await expect(page.getByRole('button', { name: '确认并生成' })).toBeDisabled()
    expect(writes).toBe(0)
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    await page.getByRole('button', { name: '读取最新草稿' }).click()
    await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('另一页已经保存的新草稿')
    expect(writes).toBe(0)
  } finally { await other.close() }
})

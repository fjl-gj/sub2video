import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

const rawCode = 'S2V-MOCK-ONETIME-ONLY'
const policy = { required: false, userInvitesEnabled: true, userInviteLimit: 3, userInviteCredit: 5, userInviteDays: 7 }
const invitation = {
  id: 'inv_fixture', maskedCode: 'S2V-****-ONLY', label: '首批创作者', maxUses: 1,
  usedCount: 0, credit: 5, issuedCredit: 5, effectiveCredit: 5,
  expiresAt: '2026-12-01T04:00:00Z', source: 'admin', createdAt: '2026-11-24T04:00:00Z',
  ownerId: 'usr_fixture', ownerName: '林默', status: 'active',
}

async function setup(page: Page, admin = true, options?: { noQuota?: boolean; failure?: boolean; many?: boolean }) {
  await mockApi(page, { admin, portal: admin ? 'admin' : 'client' })
  const prefix = admin ? '/admin' : '/client'
  const calls: { path: string; method: string; body: Record<string, unknown> | null }[] = []
  let currentPolicy = { ...policy }
  let revoked = false
  let created = false
  let readMode: 'ready' | 'hold' | 'fail' = 'ready'
  const pendingReads: (() => void)[] = []
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    if (!path.startsWith(`${prefix}/invitation`)) return route.fallback()
    calls.push({ path, method: request.method(), body: request.postData() ? request.postDataJSON() : null })
    if (path.endsWith('/invitation-settings')) {
      if (request.method() === 'PUT') currentPolicy = request.postDataJSON()
      return route.fulfill({ json: currentPolicy })
    }
    if (path.endsWith('/revoke')) {
      revoked = true
      return route.fulfill({ json: { status: 'revoked' } })
    }
    if (path.endsWith('/uses')) return route.fulfill({ json: {
      items: [{ userId: 'usr_invitee', displayName: '新朋友', email: 'private@example.test', maskedEmail: 'p***@example.test', credit: 5, createdAt: '2026-11-24T05:00:00Z' }], total: 1, page: 1, pageSize: 10,
    } })
    if (request.method() === 'POST') {
      if (options?.failure) return route.fulfill({ status: 503, json: { message: '暂时不可用' } })
      created = true
      const body = request.postDataJSON()
      return route.fulfill({ json: { invitation: { ...invitation, ...body, source: admin ? 'admin' : 'user' }, code: rawCode } })
    }
    if (readMode === 'hold') await new Promise<void>(resolve => pendingReads.push(resolve))
    if (readMode === 'fail') return route.fulfill({ status: 503, json: { message: '列表暂时不可用' } })
    const current = { ...invitation, source: admin ? 'admin' : 'user', status: revoked ? 'revoked' : 'active' }
    const items = options?.many ? Array.from({ length: 10 }, (_, index) => ({ ...current, id: `inv_${index}`, label: `体验邀请 ${index + 1}` })) : [current]
    return route.fulfill({ json: { items, total: options?.many ? 25 : 1, page: Number(url.searchParams.get('page') || 1), pageSize: 10, policy: currentPolicy,
      ...(!admin ? { quota: { limit: 3, used: 1, reserved: created ? 2 : 1, availableToIssue: options?.noQuota || created ? 0 : 1 } } : {}),
    } })
  })
  await page.goto(admin ? '/admin/customers' : '/app/wallet')
  await page.getByRole('button', { name: admin ? '邀请管理' : '邀请好友', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: admin ? '邀请管理' : '邀请好友', exact: true })
  await expect(dialog.getByText(options?.many ? '体验邀请 1' : 'S2V-****-ONLY', { exact: true })).toBeVisible()
  return { dialog, calls, setReadMode: (mode: typeof readMode) => {
    readMode = mode
    if (mode !== 'hold') pendingReads.splice(0).forEach(resolve => resolve())
  } }
}

test('admin creates a one-time invitation with fragment sharing and explicit close confirmation', async ({ page }) => {
  const { dialog, calls } = await setup(page)
  await dialog.getByRole('button', { name: '创建邀请码', exact: true }).click()
  await dialog.getByLabel('邀请备注', { exact: true }).fill('合作创作者')
  await dialog.getByLabel('绑定邮箱（可选）', { exact: true }).fill('guest@example.test')
  await expect(dialog.getByLabel('最多注册人数')).toHaveValue('1')
  await expect(dialog.getByLabel('每人体验额度（元）')).toHaveValue('0')
  await dialog.getByLabel('最多注册人数').fill('2')
  await dialog.getByLabel('每人体验额度（元）').fill('8.5')
  const submit = dialog.getByRole('button', { name: '创建邀请码', exact: true })
  await expect(submit).toBeDisabled()
  await dialog.getByRole('checkbox', { name: '我已确认邀请范围及体验额度' }).check()
  await submit.click()
  await expect(dialog.getByLabel('新邀请码', { exact: true })).toHaveValue(rawCode)
  const link = await dialog.getByLabel('邀请注册链接', { exact: true }).inputValue()
  expect(new URL(link).pathname).toBe('/auth/register')
  expect(new URL(link).search).toBe('')
  expect(new URL(link).hash).toBe(`#invite=${rawCode}`)
  const post = calls.find(call => call.method === 'POST')!
  expect(post.body).toMatchObject({ label: '合作创作者', email: 'guest@example.test', maxUses: 2, credit: 8.5 })
  expect(Date.parse(String(post.body?.expiresAt))).toBeGreaterThan(Date.now())
  expect(await page.evaluate(code => JSON.stringify(localStorage).includes(code), rawCode)).toBe(false)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  const confirmation = page.getByRole('alertdialog', { name: '关闭后不能重新读取原码' })
  await expect(confirmation).toBeVisible()
  await confirmation.getByRole('button', { name: '继续记录' }).click()
  await dialog.getByRole('checkbox', { name: '我已复制或记录邀请码' }).check()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: '邀请管理', exact: true }).click()
  await expect(dialog.getByLabel('新邀请码', { exact: true })).toHaveCount(0)
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
})

test('admin invitation settings preserve the independent registration switch and revoke history', async ({ page }) => {
  const { dialog, calls } = await setup(page)
  await dialog.getByRole('tab', { name: '邀请设置', exact: true }).click()
  await dialog.getByRole('checkbox', { name: '注册必须填写邀请码' }).check()
  await dialog.getByLabel('每人最多成功邀请人数').fill('4')
  await dialog.getByLabel('好友体验额度（元）').fill('3')
  await dialog.getByLabel('用户邀请码有效天数').fill('14')
  await dialog.getByRole('button', { name: '保存邀请设置', exact: true }).click()
  await expect(page.getByText('邀请设置已保存', { exact: true })).toBeVisible()
  expect(calls.find(call => call.method === 'PUT')?.body).toEqual({ required: true, userInvitesEnabled: true, userInviteLimit: 4, userInviteCredit: 3, userInviteDays: 14 })
  await dialog.getByRole('tab', { name: '邀请码', exact: true }).click()
  await dialog.getByRole('button', { name: '停用', exact: true }).click()
  const confirmation = page.getByRole('alertdialog', { name: '停用这个邀请码？' })
  await expect(confirmation.getByText(/已注册账号和体验额度保留/)).toBeVisible()
  await confirmation.getByRole('button', { name: '确认停用', exact: true }).click()
  await expect(dialog.getByText('已停用', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '停用', exact: true })).toBeDisabled()
  await expect(dialog.getByText('S2V-****-ONLY', { exact: true })).toBeVisible()
  expect(calls.filter(call => call.path.endsWith('/revoke'))).toHaveLength(1)
})

test('client uses policy-controlled single-use invitations and masked registration records', async ({ page }) => {
  const { dialog, calls } = await setup(page, false)
  await expect(dialog.getByText('还可创建1个邀请码')).toBeVisible()
  await dialog.getByRole('button', { name: '使用记录', exact: true }).click()
  await expect(dialog.getByText('新朋友', { exact: true })).toBeVisible()
  await expect(dialog.getByText('p***@example.test', { exact: true })).toBeVisible()
  await expect(dialog.getByText('private@example.test', { exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '返回列表', exact: true }).click()
  await dialog.getByRole('button', { name: '创建邀请码', exact: true }).click()
  await expect(dialog.getByLabel('最多注册人数')).toHaveCount(0)
  await expect(dialog.getByLabel('每人体验额度（元）')).toHaveCount(0)
  await dialog.getByLabel('邀请备注', { exact: true }).fill('朋友')
  await dialog.getByRole('checkbox', { name: '我已确认邀请范围及体验额度' }).check()
  await dialog.getByRole('button', { name: '创建邀请码', exact: true }).click()
  await expect(dialog.getByLabel('新邀请码', { exact: true })).toHaveValue(rawCode)
  expect(calls.find(call => call.method === 'POST')?.body).toEqual({ label: '朋友' })
})

test('client with no quota cannot issue a new code', async ({ page }) => {
  const { dialog, calls } = await setup(page, false, { noQuota: true })
  await expect(dialog.getByText('还可创建0个邀请码')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeDisabled()
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(0)
})

test('uncertain creation result requires a successful fresh list across views and reopening', async ({ page }) => {
  const { dialog, calls, setReadMode } = await setup(page, true, { failure: true })
  await dialog.getByRole('button', { name: '创建邀请码', exact: true }).click()
  await dialog.getByLabel('邀请备注', { exact: true }).fill('请先核对这一项')
  await dialog.getByRole('checkbox', { name: '我已确认邀请范围及体验额度' }).check()
  await dialog.getByRole('button', { name: '创建邀请码', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('创建结果尚未确认')
  await expect(dialog.getByLabel('邀请备注', { exact: true })).toHaveValue('请先核对这一项')
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeDisabled()
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  setReadMode('hold')
  await dialog.getByRole('button', { name: '返回列表', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeDisabled()
  await dialog.getByRole('tab', { name: '邀请设置', exact: true }).click()
  await dialog.getByRole('tab', { name: '邀请码', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '邀请管理', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeDisabled()
  setReadMode('fail')
  await expect(dialog.getByText(/暂时无法核对邀请码列表，请重新读取后再创建/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeDisabled()
  setReadMode('ready')
  await dialog.getByRole('button', { name: '重新读取', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeEnabled()
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
})

test('invitation dialog has a single scroll region and reachable footer on short mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: testInfo.project.name === 'mobile' ? 390 : 1440, height: testInfo.project.name === 'mobile' ? 540 : 900 })
  const { dialog, calls } = await setup(page, true, { many: true })
  const bounds = await dialog.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  const body = dialog.locator('.invitations-body')
  expect(await body.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeInViewport()
  await body.evaluate(element => { element.scrollTop = element.scrollHeight })
  await dialog.getByRole('button', { name: '下一页', exact: true }).click()
  await expect.poll(() => calls.filter(call => call.method === 'GET').length).toBeGreaterThan(1)
  await page.screenshot({ path: testInfo.outputPath('invitation-list.png') })
  await dialog.getByRole('button', { name: '创建邀请码', exact: true }).click()
  await body.evaluate(element => { element.scrollTop = element.scrollHeight })
  await dialog.getByRole('checkbox', { name: '我已确认邀请范围及体验额度' }).check()
  await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('invitation-create.png') })
})

for (const [admin, title, snapshot] of [
  [true, '邀请管理', 'admin-invitations.png'],
  [false, '邀请好友', 'client-invitations.png'],
] as const) {
  test(`visual ${title} invitation list`, async ({ page }) => {
    const { dialog } = await setup(page, admin)
    await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeEnabled()
    await page.evaluate(() => document.fonts.ready)
    await expect(page).toHaveScreenshot(snapshot, {
      fullPage: true,
      animations: 'disabled',
    })
  })
}

test('invitation dialogs preserve responsive geometry at 320, 768, 1024 and 1920 widths', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The desktop project covers the additional responsive widths.')
  for (const admin of [true, false]) {
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      reducedMotion: 'reduce',
      colorScheme: 'light',
    })
    try {
      const page = await context.newPage()
      const { dialog } = await setup(page, admin)
      for (const width of [320, 768, 1024, 1920]) {
        const height = width === 320 ? 540 : 900
        await page.setViewportSize({ width, height })
        await test.step(`${admin ? 'admin' : 'client'} ${width}×${height}`, async () => {
          const samples: unknown[] = []
          const started = Date.now()
          let previous = ''
          try {
            await expect.poll(async () => {
              const sample = await dialog.evaluate(element => {
                const bounds = element.getBoundingClientRect()
                const style = getComputedStyle(element)
                return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, viewportWidth: innerWidth, viewportHeight: innerHeight, maxHeight: style.maxHeight, transitionProperty: style.transitionProperty, transitionDuration: style.transitionDuration }
              })
              samples.push({ elapsedMs: Date.now() - started, ...sample })
              const geometry = JSON.stringify([sample.x, sample.y, sample.width, sample.height])
              const stable = geometry === previous
              previous = geometry
              return stable && sample.viewportWidth === width && sample.viewportHeight === height && sample.x >= 0 && sample.y >= 0 && sample.x + sample.width <= width && sample.y + sample.height <= height
            }, { message: 'Wait for the viewport resize transition to settle within the viewport' }).toBe(true)
          } finally {
            await testInfo.attach(`${admin ? 'admin' : 'client'}-${width}-geometry`, { body: JSON.stringify(samples, null, 2), contentType: 'application/json' })
          }
          const bounds = await dialog.boundingBox()
          expect(bounds).not.toBeNull()
          expect(bounds!.x).toBeGreaterThanOrEqual(0)
          expect(bounds!.y).toBeGreaterThanOrEqual(0)
          expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
          expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height)
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
          expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
          const body = dialog.locator('.invitations-body')
          expect(await body.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
          await body.evaluate(element => { element.scrollTop = element.scrollHeight })
          await expect(dialog.getByRole('heading', { name: admin ? '邀请管理' : '邀请好友', exact: true })).toBeInViewport({ ratio: 1 })
          await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeInViewport({ ratio: 1 })
          await expect(dialog.getByRole('button', { name: '创建邀请码', exact: true })).toBeInViewport({ ratio: 1 })
        })
      }
    } finally { await context.close() }
  }
})

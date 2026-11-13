import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const picture = (name: string, buffer = png, mimeType = 'image/png') => ({ name, mimeType, buffer })
const tenPictures = () => Array.from({ length: 10 }, (_, index) => picture(`batch-${String(index + 1).padStart(2, '0')}.png`))

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

async function fixture(page: Page, config?: { maxImages?: number; status?: number; delayed?: boolean }) {
  await mockApi(page)
  const options = { maxImages: config && 'maxImages' in config ? config.maxImages : 9, status: config?.status || 200 }
  const response = gate()
  if (!config?.delayed) response.release()
  const capabilityRequests: string[] = []
  const paidWrites: string[] = []
  const estimates: Record<string, unknown>[] = []
  await page.route('**/api/v1/client/create/options?*', async route => {
    const mode = new URL(route.request().url()).searchParams.get('modeId')
    if (mode === 'mode_multi') {
      capabilityRequests.push(route.request().url())
      await response.ready
      if (options.status !== 200) return route.fulfill({ status: options.status, json: { message: '图片能力暂不可用' } })
    }
    return route.fulfill({ json: { durations: [6, 10], resolutions: ['768p'], aspectRatios: ['16:9'], supportsGeneratedAudio: false, minImages: mode === 'mode_first_last' ? 2 : mode === 'mode_multi' ? 1 : 0, maxImages: mode === 'mode_first_last' ? 2 : mode === 'mode_multi' ? options.maxImages : 0, defaultDuration: 6, defaultResolution: '768p' } })
  })
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates.push(route.request().postDataJSON())
    return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } }, billing: { estimatedTotal: .18, currency: 'CNY', pricePerSecond: .03 } } })
  })
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname
    if (request.method() !== 'GET' && /^\/api\/v1\/client\/(uploads|tasks)(\/|$)/.test(pathname) && !pathname.endsWith('/estimate')) paidWrites.push(pathname)
  })
  await page.goto('/app/create')
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
  await expect(page.getByLabel('画面描述', { exact: true })).toBeEditable()
  return { options, response, capabilityRequests, paidWrites, estimates }
}

async function savedDraft(page: Page) {
  return page.evaluate(userId => new Promise<{ modeId: string; prompt: string; duration: number; images: ({ name: string; size: number; local: boolean } | null)[] } | null>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(new Error('Could not read the draft fixture'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onerror = () => { db.close(); reject(new Error('Could not read saved images')) }
      read.onsuccess = () => {
        const value = read.result as { draft: { modeId: string; prompt: string; duration: number; images: (File | null)[] } } | undefined
        db.close()
        resolve(value ? { modeId: value.draft.modeId, prompt: value.draft.prompt, duration: value.draft.duration, images: value.draft.images.map(image => image ? { name: image.name, size: image.size, local: image instanceof File } : null) } : null)
      }
    }
  }), fixtureUser.id)
}

async function dropPictures(page: Page, input: Locator, names: string[]) {
  const transfer = await page.evaluateHandle(({ names, bytes }) => {
    const data = new DataTransfer()
    for (const name of names) data.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }))
    return data
  }, { names, bytes: [...png] })
  try {
    await input.dispatchEvent('dragover', { dataTransfer: transfer })
    await input.dispatchEvent('drop', { dataTransfer: transfer })
  } finally { await transfer.dispose() }
}

test('text-mode multi-select reads target capacity, preserves order and draft references, and never uploads before confirmation', async ({ page }) => {
  const context = await fixture(page, { delayed: true, maxImages: 9 })
  try {
    const prompt = '保留文字、项目与参考图顺序'
    const inline = page.getByLabel('画面描述', { exact: true })
    await inline.fill(prompt)
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
    const input = page.getByLabel('添加本地参考图', { exact: true })
    await expect(input).toHaveAttribute('multiple', '')
    const selected = tenPictures()
    await input.setInputFiles(selected)
    await expect.poll(() => context.capabilityRequests.length).toBe(1)
    await expect(page.getByRole('tab', { name: '文生视频', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('button', { name: '添加本地参考图片', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '添加本地参考图片', exact: true })).toHaveAttribute('aria-busy', 'true')
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
    await expect.poll(async () => (await savedDraft(page))?.prompt).toBe(prompt)
    await dropPictures(page, inline, ['duplicate-click.png'])
    expect(context.capabilityRequests).toHaveLength(1)
    context.response.release()
    await expect(page.getByRole('tab', { name: '多图参考', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText('已加入 9 张，未加入 1 张；当前模式最多 9 张参考图片。', { exact: true })).toBeVisible()
    await expect.poll(async () => (await savedDraft(page))?.images.map(image => image?.name)).toEqual(selected.slice(0, 9).map(file => file.name))
    expect((await savedDraft(page))?.images.every(image => image?.local && image.size === png.length)).toBe(true)
    await expect(inline).toHaveValue(prompt)
    await expect(input).toHaveValue('')
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: '插入图片引用', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '编辑画面描述', exact: true })
    await expect(editor.getByRole('option')).toHaveCount(9)
    await expect(editor.getByRole('option', { name: '引用@图片9', exact: true })).toContainText('batch-09.png')
    await editor.getByRole('option', { name: '引用@图片9', exact: true }).click()
    await editor.getByRole('button', { name: '应用提示词', exact: true }).click()
    await expect(inline).toHaveValue(prompt + '@图片9')
    await expect.poll(async () => (await savedDraft(page))?.prompt).toBe(prompt + '@图片9')
    await page.reload()
    await expect(inline).toHaveValue(prompt + '@图片9')
    await expect(page.locator('.creation-reference-count')).toContainText('9 / 9')
    expect(context.paidWrites).toEqual([])
  } finally { context.response.release() }
})

test('current multi-image mode appends valid files after old images and reports each invalid file and every skipped item', async ({ page }) => {
  const context = await fixture(page, { maxImages: 4 })
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await expect(page.locator('.creation-reference-limit')).toHaveText('4')
  await page.getByLabel('添加参考图', { exact: true }).setInputFiles(picture('old.png'))
  await page.getByLabel('画面描述', { exact: true }).fill('保留@图片1的主体')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles([
    picture('new-1.png'), picture('invalid.gif', png, 'image/gif'), picture('empty.png', Buffer.alloc(0)),
    picture('too-large.webp', Buffer.alloc(12 * 1024 * 1024 + 1), 'image/webp'), picture('new-2.png'), picture('new-3.png'), picture('over-limit.png'),
  ])
  for (const name of ['invalid.gif', 'empty.png', 'too-large.webp']) await expect(page.getByText(`${name}：请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。`, { exact: true })).toBeVisible()
  await expect(page.getByText('已加入 3 张，未加入 4 张；当前模式最多 4 张参考图片。', { exact: true })).toBeVisible()
  await expect.poll(async () => (await savedDraft(page))?.images.map(image => image?.name)).toEqual(['old.png', 'new-1.png', 'new-2.png', 'new-3.png'])
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('保留@图片1的主体')
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  expect(context.paidWrites).toEqual([])
})

test('generic first-last selection fills only empty frame slots while individual replacement remains single-file', async ({ page }) => {
  const context = await fixture(page)
  await page.getByRole('tab', { name: '首尾帧', exact: true }).click()
  const first = page.getByLabel('首帧图片', { exact: true })
  const last = page.getByLabel('尾帧图片', { exact: true })
  await expect(first).not.toHaveAttribute('multiple')
  await expect(last).not.toHaveAttribute('multiple')
  await last.setInputFiles(picture('keep-last.png'))
  await page.getByLabel('画面描述', { exact: true }).fill('从@图片1过渡到@图片2')
  await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles([picture('fill-first.png'), picture('skip-1.png'), picture('skip-2.png')])
  await expect(page.getByText('已加入 1 张，未加入 2 张；当前模式最多 2 张参考图片。', { exact: true })).toBeVisible()
  await expect.poll(async () => (await savedDraft(page))?.images.map(image => image?.name)).toEqual(['fill-first.png', 'keep-last.png'])
  await first.setInputFiles(picture('replace-first.png'))
  await expect.poll(async () => (await savedDraft(page))?.images.map(image => image?.name)).toEqual(['replace-first.png', 'keep-last.png'])
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('从@图片1过渡到@图片2')
  expect(context.paidWrites).toEqual([])
})

for (const surface of ['inline', 'expanded'] as const) {
  test(`a ${surface} prompt drop accepts the whole batch once and keeps prompt editing independent`, async ({ page }) => {
    const context = await fixture(page, { maxImages: 3 })
    let input = page.getByLabel('画面描述', { exact: true })
    if (surface === 'expanded') {
      await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
      input = page.getByRole('textbox', { name: '提示词内容', exact: true })
    }
    await input.fill('拖入图片时保留这段正文')
    const names = tenPictures().map(file => file.name)
    await dropPictures(page, input, names)
    await expect.poll(async () => (await savedDraft(page))?.images.map(image => image?.name)).toEqual(names.slice(0, 3))
    expect(context.capabilityRequests).toHaveLength(1)
    await expect(input).toHaveValue('拖入图片时保留这段正文')
    if (surface === 'expanded') await page.getByRole('dialog', { name: '编辑画面描述', exact: true }).getByRole('button', { name: '应用提示词', exact: true }).click()
    await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('拖入图片时保留这段正文')
    expect(context.paidWrites).toEqual([])
  })
}

for (const change of ['mode', 'prompt', 'parameter', 'conflict', 'session'] as const) {
  test(`a late reference-capacity response cannot overwrite a changed ${change} context`, async ({ page }) => {
    const context = await fixture(page, { maxImages: 9, delayed: true })
    try {
      const inline = page.getByLabel('画面描述', { exact: true })
      await inline.fill('原草稿')
      await expect.poll(async () => (await savedDraft(page))?.prompt).toBe('原草稿')
      await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles([picture('late-1.png'), picture('late-2.png')])
      await expect.poll(() => context.capabilityRequests.length).toBe(1)
      if (change === 'mode') {
        await page.getByRole('tab', { name: '首尾帧', exact: true }).click()
        await page.getByLabel('尾帧图片', { exact: true }).setInputFiles(picture('new-last.png'))
        await inline.fill('新的首尾帧草稿')
      } else if (change === 'prompt') await inline.fill('正在继续编辑的新正文')
      else if (change === 'parameter') {
        await page.getByRole('button', { name: '创作偏好', exact: true }).click()
        await page.getByRole('combobox', { name: '时长', exact: true }).click()
        await page.getByRole('option', { name: '10 秒', exact: true }).click()
        await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
      } else if (change === 'conflict') {
        await page.evaluate(userId => window.dispatchEvent(new StorageEvent('storage', { key: `s2v.react-draft-revision.${userId}`, newValue: 'other-tab-revision' })), fixtureUser.id)
        await expect(page.getByText('草稿已在其他页面更新', { exact: true })).toBeVisible()
      } else {
        await page.evaluate(() => {
          const key = 's2v_client_auth_session'
          const session = JSON.parse(localStorage.getItem(key)!)
          localStorage.setItem(key, JSON.stringify({ ...session, id: 'changed-session' }))
        })
      }
      context.response.release()
      if (change !== 'session') await expect(page.getByText('创作状态已改变，本次选择的 2 张图片未加入，请重新选择。', { exact: true })).toBeVisible()
      else await expect(page.getByRole('button', { name: '添加本地参考图片', exact: true })).toBeEnabled()
      if (change === 'mode') {
        await expect(page.getByRole('tab', { name: '首尾帧', exact: true })).toHaveAttribute('aria-selected', 'true')
        await expect.poll(async () => (await savedDraft(page))?.images.map(image => image?.name || null)).toEqual([null, 'new-last.png'])
        await expect(inline).toHaveValue('新的首尾帧草稿')
      } else {
        await expect(page.getByRole('tab', { name: '文生视频', exact: true })).toHaveAttribute('aria-selected', 'true')
        expect((await savedDraft(page))?.images).toEqual([])
        if (change === 'prompt') await expect(inline).toHaveValue('正在继续编辑的新正文')
        if (change === 'parameter') await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('10 秒')
      }
      expect(context.paidWrites).toEqual([])
    } finally { context.response.release() }
  })
}

for (const unavailable of ['zero', 'missing', 'provider'] as const) {
  test(`a ${unavailable} target capability rejects the batch without fallback limits and permits selecting the same files again`, async ({ page }) => {
    const context = await fixture(page, unavailable === 'provider' ? { status: 503, maxImages: 9 } : { maxImages: unavailable === 'zero' ? 0 : undefined })
    const selected = tenPictures()
    const input = page.getByLabel('添加本地参考图', { exact: true })
    await input.setInputFiles(selected)
    await expect(page.getByText(unavailable === 'provider' ? '图片能力暂不可用；未加入 10 张，请重新选择。' : '当前模式暂不支持参考图片，未加入 10 张，请重新选择模式。', { exact: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: '文生视频', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(input).toBeEnabled()
    await expect(input).toHaveValue('')
    context.options.status = 200
    context.options.maxImages = 3
    await input.setInputFiles(selected)
    await expect(page.getByText('已加入 3 张，未加入 7 张；当前模式最多 3 张参考图片。', { exact: true })).toBeVisible()
    await expect.poll(async () => (await savedDraft(page))?.images.map(image => image?.name)).toEqual(selected.slice(0, 3).map(file => file.name))
    expect(context.paidWrites).toEqual([])
  })
}

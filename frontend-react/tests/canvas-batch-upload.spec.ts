import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type { CanvasDocument, CanvasItem } from '../src/features/image-canvas/types'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const files = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `image-${String(index + 1).padStart(2, '0')}.png`, mimeType: 'image/png', buffer: png }))

async function batchApi(page: Page, options?: { nodes?: number; refs?: number; failOnce?: string; malformed?: 'project' | 'id' | 'path'; delayFirst?: boolean }) {
  await mockApi(page)
  const documents = new Map<string, CanvasDocument>()
  const getDocument = (id = 'prj_1') => {
    if (!documents.has(id)) documents.set(id, { projectId: id, revision: 0, nodes: Array.from({ length: options?.nodes || 0 }, (_, index): CanvasItem => ({ id: `existing_${index}`, type: 'text', text: '已有内容', x: index * 320, y: 48, width: 256, height: 160 })), viewport: { x: 0, y: 0, zoom: 1 }, draft: { prompt: '', modelId: 'image_flare', size: '1024x1024', quality: 'low', sourceMeta: { refs: Array.from({ length: options?.refs || 0 }, (_, index) => ({ type: 'asset', id: `old_ref_${index}` })) } } })
    return documents.get(id)!
  }
  const calls: Array<{ name: string; project: string }> = []
  const uploaded: string[] = []
  const attempts = new Map<string, number>()
  let active = 0
  let maxActive = 0
  let release: () => void = () => undefined
  const firstGate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/client/projects?*', route => route.fulfill({ json: { currentProjectId: 'prj_1', items: [{ id: 'prj_1', name: '我的第一部短片', fileCount: 0, trashed: false }, { id: 'prj_2', name: '第二个项目', fileCount: 0, trashed: false }] } }))
  await page.route('**/api/v1/client/images/catalog', route => route.fulfill({ json: { available: true, pricingRevision: 'p1', maxCount: 1, maxReferences: 4, models: [{ id: 'image_flare', name: 'Flare', sizes: ['1024x1024'], qualities: ['low'], supportsReference: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: .05 }] }] } }))
  await page.route('**/api/v1/client/projects/*/canvas', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!
    const current = getDocument(id)
    if (route.request().method() === 'GET') return route.fulfill({ json: current })
    const body = route.request().postDataJSON()
    expect(body.expectedRevision).toBe(current.revision)
    const next = { ...current, nodes: body.nodes, draft: body.draft, viewport: body.viewport, revision: current.revision + 1 }
    documents.set(id, next)
    return route.fulfill({ json: next })
  })
  await page.route('**/api/v1/client/assets/*', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/projects/*/files/*', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/projects/*/assets*', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/v1/client/projects/*/uploads?*', async route => {
    const project = new URL(route.request().url()).pathname.split('/').at(-2)!
    const name = /filename="([^"]+)"/.exec(route.request().postData() || '')?.[1] || ''
    calls.push({ name, project }); active++; maxActive = Math.max(maxActive, active)
    const attempt = (attempts.get(name) || 0) + 1; attempts.set(name, attempt)
    try {
      if (options?.delayFirst && calls.length === 1) await firstGate
      if (options?.failOnce === name && attempt === 1) return await route.fulfill({ status: 400, json: { message: '本次上传失败，请重试' } })
      const id = `asset_${name.replace(/[^a-z0-9]/g, '_')}`
      uploaded.push(id)
      return await route.fulfill({ json: { item: { id: options?.malformed === 'id' ? '' : id, name, type: 'image', url: `/api/v1/client/projects/${options?.malformed === 'project' ? 'prj_other' : project}/files/${id}` }, path: options?.malformed === 'path' ? ['其他目录'] : ['资产', '素材'] } })
    } finally { active-- }
  })
  return { calls, uploaded, getDocument, release: () => release(), maxActive: () => maxActive }
}

async function openCanvas(page: Page) {
  await page.goto('/app/create/image?project=prj_1')
  await expect(page.getByRole('combobox', { name: '画布项目', exact: true })).toContainText('我的第一部短片')
  await expect(page.getByRole('button', { name: '项目资产', exact: true })).toBeEnabled()
}

async function choose(page: Page, count: number, reference = false) {
  if (reference) {
    const expand = page.getByRole('button', { name: '展开图片创作栏', exact: true })
    if (await expand.isVisible()) await expand.click()
    await page.getByRole('button', { name: '添加参考图片', exact: true }).click()
    await page.getByRole('menuitem', { name: '上传参考图', exact: true }).click()
  }
  await page.getByLabel(reference ? '选择参考图片文件' : '选择画布图片文件', { exact: true }).setInputFiles(files(count))
  return page.getByRole('dialog', { name: reference ? '上传参考图片' : '上传图片到画布', exact: true })
}

test('ten images require one confirmation and create distinct saved grid nodes using sequential requests', async ({ page }) => {
  const fixture = await batchApi(page)
  await openCanvas(page)
  const dialog = await choose(page, 10)
  await expect(dialog).toContainText('0 / 10 张已上传')
  expect(fixture.calls).toEqual([])
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect.poll(() => fixture.getDocument().nodes.length).toBe(10)
  expect(fixture.calls.map(item => item.name)).toEqual(files(10).map(item => item.name))
  expect(fixture.maxActive()).toBe(1)
  const nodes = fixture.getDocument().nodes
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j]
    expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true)
  }
  expect(new Set(nodes.map(item => item.assetId)).size).toBe(10)
  expect(fixture.getDocument().draft?.sourceMeta?.refs).toEqual([])
  await page.reload()
  await expect.poll(() => fixture.getDocument().nodes.length).toBe(10)
})

test('canvas batches support more than ten and respect only the remaining 200-node capacity', async ({ page }) => {
  const fixture = await batchApi(page)
  await openCanvas(page)
  const dialog = await choose(page, 11)
  await expect(dialog).toContainText('0 / 11 张已上传')
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(fixture.calls).toHaveLength(11)
})

test('cancelled batches never upload, save assets, or add nodes', async ({ page }) => {
  const fixture = await batchApi(page)
  await openCanvas(page)
  const dialog = await choose(page, 10)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(fixture.calls).toEqual([])
  expect(fixture.uploaded).toEqual([])
  expect(fixture.getDocument().nodes).toEqual([])
})

test('invalid and empty files are excluded visibly before the remaining images are confirmed', async ({ page }) => {
  const fixture = await batchApi(page)
  await openCanvas(page)
  await page.getByLabel('选择画布图片文件', { exact: true }).setInputFiles([...files(2), { name: 'not-an-image.txt', mimeType: 'text/plain', buffer: Buffer.from('text') }, { name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) }])
  const dialog = page.getByRole('dialog', { name: '上传图片到画布', exact: true })
  await expect(dialog).toContainText('未加入 2 张')
  expect(fixture.calls).toEqual([])
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(fixture.calls.map(item => item.name)).toEqual(files(2).map(item => item.name))
})

test('one failed file is retried explicitly while known successful files are never uploaded again', async ({ page }) => {
  const fixture = await batchApi(page, { failOnce: 'image-04.png' })
  await openCanvas(page)
  const dialog = await choose(page, 10)
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect(dialog).toContainText('9 / 10 张已上传')
  await expect(dialog.getByRole('button', { name: '重试失败项', exact: true })).toBeEnabled()
  expect(fixture.calls).toHaveLength(10)
  await dialog.getByRole('button', { name: '重试失败项', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(fixture.calls).toHaveLength(11)
  expect(fixture.calls[10].name).toBe('image-04.png')
  expect(fixture.getDocument().nodes).toHaveLength(10)
})

test('a synchronous upload gate prevents a double click from starting two copies of a batch', async ({ page }) => {
  const fixture = await batchApi(page, { delayFirst: true })
  await openCanvas(page)
  const dialog = await choose(page, 10)
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click() })
  await expect.poll(() => fixture.calls.length).toBe(1)
  await expect(dialog).toContainText('正在上传 1 / 10')
  fixture.release()
  await expect(dialog).not.toBeVisible()
  expect(fixture.calls).toHaveLength(10)
})

test('canvas capacity truncation is visible before confirming any upload', async ({ page }) => {
  const fixture = await batchApi(page, { nodes: 198 })
  await openCanvas(page)
  const dialog = await choose(page, 5)
  await expect(dialog).toContainText('未加入 3 张')
  await expect(dialog).toContainText('0 / 2 张已上传')
  expect(fixture.calls).toHaveLength(0)
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(fixture.getDocument().nodes).toHaveLength(200)
  expect(fixture.calls).toHaveLength(2)
})

for (const refs of [0, 3]) test(`reference batches atomically fill only ${4 - refs} remaining slots and never create canvas nodes`, async ({ page }) => {
  const fixture = await batchApi(page, { refs })
  await openCanvas(page)
  const dialog = await choose(page, 10, true)
  await expect(dialog).toContainText(`未加入 ${6 + refs} 张`)
  expect(fixture.calls).toEqual([])
  await dialog.getByRole('button', { name: '上传并用作参考', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const result = fixture.getDocument()
  expect(fixture.calls).toHaveLength(4 - refs)
  expect(result.nodes).toEqual([])
  expect(result.draft?.sourceMeta?.refs).toHaveLength(4)
  expect(result.draft?.sourceMeta?.refs.slice(refs).map(item => item.id)).toEqual(fixture.uploaded)
})

for (const malformed of ['project', 'id', 'path'] as const) test(`a mismatched ${malformed} receipt cannot insert a canvas node`, async ({ page }) => {
  const fixture = await batchApi(page, { malformed })
  await openCanvas(page)
  const dialog = await choose(page, 1)
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect(dialog).toContainText('上传返回信息不匹配')
  expect(fixture.getDocument().nodes).toEqual([])
})

test('changing the auth session stops the remaining batch and rejects the late receipt', async ({ page }) => {
  const fixture = await batchApi(page, { delayFirst: true })
  await openCanvas(page)
  const dialog = await choose(page, 10)
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect.poll(() => fixture.calls.length).toBe(1)
  await page.evaluate(() => { const key = 's2v_client_auth_session'; const old = JSON.parse(localStorage.getItem(key)!); localStorage.setItem(key, JSON.stringify({ ...old, id: 'another-session' })) })
  fixture.release()
  await expect(dialog).not.toBeVisible()
  expect(fixture.calls).toHaveLength(1)
  expect(fixture.getDocument().nodes).toEqual([])
})

test('leaving for another project stops the old queue and never inserts its late receipt into the new canvas', async ({ page }) => {
  const fixture = await batchApi(page, { delayFirst: true })
  await openCanvas(page)
  const dialog = await choose(page, 10)
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect.poll(() => fixture.calls.length).toBe(1)
  await page.getByRole('link', { name: 'AI-Video', exact: true, includeHidden: true }).evaluate(element => (element as HTMLAnchorElement).click())
  await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: '视频项目', exact: true }).click()
  await page.getByRole('option', { name: '第二个项目', exact: true }).click()
  await page.getByRole('link', { name: 'AI-Image', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '画布项目', exact: true })).toContainText('第二个项目')
  fixture.release()
  await expect.poll(() => fixture.uploaded.length).toBe(1)
  expect(fixture.calls).toEqual([{ name: 'image-01.png', project: 'prj_1' }])
  expect(fixture.getDocument('prj_1').nodes).toEqual([])
  expect(fixture.getDocument('prj_2').nodes).toEqual([])
})

test('visual batch confirmation shows ten selected files without starting uploads', async ({ page }) => {
  const fixture = await batchApi(page)
  await openCanvas(page)
  const dialog = await choose(page, 10)
  await expect(dialog.getByRole('img', { name: 'image-01.png', exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: test.info().outputPath('canvas-batch-confirmation-review.png'), animations: 'disabled' })
  await expect(page).toHaveScreenshot('client-image-canvas-batch-confirmation.png', { animations: 'disabled' })
  expect(fixture.calls).toEqual([])
})

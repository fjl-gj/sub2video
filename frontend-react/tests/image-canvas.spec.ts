import { expect, test, type Page } from '@playwright/test'
import { fillPrompt, mockApi } from './fixtures'
import type { CanvasDocument, CanvasItem } from '../src/features/image-canvas/types'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const originalNode: CanvasItem = { id: 'node_asset', type: 'image', x: 96, y: 48, width: 256, height: 312, assetId: 'asset_canvas', text: '画布图片' }
const finishedTask = {
  id: 'tsk_image_fixture', kind: 'image', title: '海边的咖啡店', prompt: '海边的咖啡店', status: '已完成', progress: 100, cost: .5, projectId: 'prj_1',
  imageParams: { modelId: 'image_flare', modelCode: 'gpt-image-2.6-flare', size: '1024x1024', quality: 'low', count: 1 },
  results: [{ id: 'result_1', url: '/api/v1/client/images/tasks/tsk_image_fixture/result', downloadUrl: '/api/v1/client/images/tasks/tsk_image_fixture/result?download=true', mimeType: 'image/png', width: 1024, height: 1024 }],
}

async function mockCanvas(page: Page, options?: { empty?: boolean; lostResponse?: boolean; conflict?: boolean; unavailable?: boolean }) {
  await mockApi(page)
  let revision = 0
  let failSave = !!options?.conflict
  let document: CanvasDocument = { projectId: 'prj_1', revision, nodes: options?.empty ? [] : [originalNode], viewport: { x: 0, y: 0, zoom: 1 }, draft: { prompt: '', modelId: 'image_flare', size: '1024x1024', quality: 'low' } }
  const writes: Array<{ path: string; body: Record<string, unknown> }> = []
  const saved: Array<typeof document> = []
  await page.route('**/api/v1/client/images/catalog', route => route.fulfill({ json: {
    available: !options?.unavailable, reason: options?.unavailable ? '图片模型尚未开放' : '', pricingRevision: 'price_1', maxCount: 1, maxReferences: 4,
    models: options?.unavailable ? [] : [{ id: 'image_flare', name: 'GPT Image 2.6 Flare', sizes: ['1024x1024', '1536x1024'], qualities: ['low', 'high'], supportsReference: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: .5 }] }],
  } }))
  await page.route('**/api/v1/client/projects/prj_1/canvas', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: document })
    const body = route.request().postDataJSON()
    if (failSave) {
      failSave = false
      document = { ...document, revision: 1, nodes: [{ ...originalNode, x: 192 }] }
      revision = 1
      return route.fulfill({ status: 409, json: { code: 'REVISION_CONFLICT', message: '画布已在其他页面更新' } })
    }
    expect(body.expectedRevision).toBe(revision)
    expect(body.nodes.every((node: Record<string, unknown>) => !('data' in node) && !('position' in node) && !('url' in node))).toBe(true)
    revision += 1
    document = { projectId: 'prj_1', revision, nodes: body.nodes, viewport: body.viewport, draft: body.draft }
    saved.push(document)
    return route.fulfill({ json: document })
  })
  await page.route('**/api/v1/client/images/estimate', route => {
    writes.push({ path: '/estimate', body: route.request().postDataJSON() })
    return route.fulfill({ json: { available: true, pricingRevision: 'price_1', billing: { basis: 'image', pricePerImage: .5, estimatedTotal: .5, currency: 'CNY' }, selection: { modelId: 'image_flare', size: '1024x1024', quality: 'low', count: 1 } } })
  })
  await page.route('**/api/v1/client/images/tasks', route => {
    const body = route.request().postDataJSON()
    writes.push({ path: '/tasks', body })
    if (options?.lostResponse) return route.abort('failed')
    return route.fulfill({ json: { task: finishedTask, balance: 255.5, orderId: 'ord_image', alreadyDone: false } })
  })
  await page.route('**/api/v1/client/images/tasks?*', route => route.fulfill({ json: { items: [finishedTask], total: 1, page: 1, pageSize: 20 } }))
  await page.route('**/api/v1/client/images/tasks/tsk_image_fixture', route => route.fulfill({ json: finishedTask }))
  await page.route('**/api/v1/client/images/tasks/tsk_image_fixture/result*', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/assets/asset_canvas', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/projects/prj_1/uploads?*', route => {
    writes.push({ path: '/upload', body: {} })
    return route.fulfill({ json: { item: { id: 'asset_canvas', name: '上传图片.png', type: 'image' }, path: ['资产', '素材'] } })
  })
  return { writes, saved, getDocument: () => document }
}

async function openCanvas(page: Page) {
  await page.goto('/app/create/image?project=prj_1')
  await expect(page.getByRole('heading', { name: '图片画布', exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '画布项目', exact: true })).toContainText('我的第一部短片')
}

async function expandComposer(page: Page) {
  await expect(page.locator('.image-canvas-composer-heading')).toBeVisible()
  const expand = page.getByRole('button', { name: '展开图片创作栏', exact: true })
  if (await expand.isVisible()) await expand.click()
}

test('image canvas moves and saves content, restores it after refresh, and keeps the document within its viewport', async ({ page }) => {
  const fixture = await mockCanvas(page)
  await openCanvas(page)
  const node = page.locator('.react-flow__node[data-id="node_asset"]')
  await node.locator('.image-canvas-node-caption').click()
  const before = await node.boundingBox()
  await page.getByRole('button', { name: '向右移动选中内容', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes[0]?.x).toBe(128)
  const moved = await node.boundingBox()
  expect(moved!.x - before!.x).toBe(32)
  await page.reload()
  await expect(node.locator('.image-canvas-node-caption')).toContainText('画布图片')
  const restored = await node.boundingBox()
  expect(restored!.x).toBe(moved!.x)
  const geometry = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, viewportWidth: innerWidth, viewportHeight: innerHeight, workspaceX: document.querySelector('.workspace-scroll')!.scrollWidth - document.querySelector('.workspace-scroll')!.clientWidth, workspaceY: document.querySelector('.workspace-scroll')!.scrollHeight - document.querySelector('.workspace-scroll')!.clientHeight }))
  expect(geometry.width).toBe(geometry.viewportWidth)
  expect(geometry.height).toBe(geometry.viewportHeight)
  expect(geometry.workspaceX).toBe(0)
  expect(geometry.workspaceY).toBe(0)
  expect(fixture.writes).toEqual([])
})

test('image canvas requires a quote and confirmation before creating one image task with an owned reference', async ({ page }) => {
  const fixture = await mockCanvas(page)
  await openCanvas(page)
  await page.locator('.react-flow__node[data-id="node_asset"] .image-canvas-node-caption').click()
  await page.getByRole('button', { name: '将图片用作参考', exact: true }).click()
  await fillPrompt(page, '图片描述', '海边的咖啡店')
  await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeDisabled()
  await expect(page.getByRole('img', { name: '参考图片 1', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  expect(fixture.writes.filter(item => item.path === '/tasks')).toHaveLength(0)
  await page.getByRole('button', { name: '¥0.50 · 生成', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '确认生成图片', exact: true })
  await expect(dialog).toBeVisible()
  expect(fixture.writes.filter(item => item.path === '/tasks')).toHaveLength(0)
  await dialog.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const requests = fixture.writes.filter(item => item.path === '/tasks')
  expect(requests).toHaveLength(1)
  expect(requests[0].body).toMatchObject({ modelId: 'image_flare', count: 1, prompt: '海边的咖啡店', projectId: 'prj_1', pricingRevision: 'price_1', sourceMeta: { refs: [{ type: 'asset', id: 'asset_canvas' }] } })
  expect(typeof requests[0].body.clientRequestId).toBe('string')
  await expect(page.locator('.react-flow__node').filter({ hasText: '海边的咖啡店' })).toHaveCount(1)
})

test('an uncertain image response is recovered after refresh using the same request without a second creation', async ({ page }) => {
  const fixture = await mockCanvas(page, { empty: true, lostResponse: true })
  await openCanvas(page)
  await expandComposer(page)
  await fillPrompt(page, '图片描述', '海边的咖啡店')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '¥0.50 · 生成', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '确认生成图片', exact: true })
  await dialog.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes.some(node => 'clientRequestId' in node)).toBe(true)
  await page.reload()
  await page.getByRole('button', { name: '恢复原请求', exact: true }).click()
  await expect(page.getByRole('button', { name: '恢复原请求', exact: true })).not.toBeVisible()
  expect(fixture.writes.filter(item => item.path === '/tasks')).toHaveLength(1)
  await expect.poll(() => fixture.getDocument().nodes.some(node => 'taskId' in node && node.taskId === finishedTask.id)).toBe(true)
})

test('a changed image price clears the rejected reservation and requires a fresh quote and confirmation', async ({ page }) => {
  await mockCanvas(page)
  const requests: Array<Record<string, unknown>> = []
  let catalogReads = 0
  let quotes = 0
  await page.route('**/api/v1/client/images/catalog', route => { catalogReads += 1; return route.fallback() })
  await page.route('**/api/v1/client/images/estimate', route => {
    quotes += 1
    const price = quotes === 1 ? .5 : .75
    return route.fulfill({ json: { available: true, pricingRevision: `price_${quotes}`, billing: { basis: 'image', pricePerImage: price, estimatedTotal: price, currency: 'CNY' }, selection: { modelId: 'image_flare', size: '1024x1024', quality: 'low', count: 1 } } })
  })
  await page.route('**/api/v1/client/images/tasks', route => {
    requests.push(route.request().postDataJSON())
    if (requests.length === 1) return route.fulfill({ status: 409, json: { code: 'PRICING_CHANGED', message: '图片价格已更新，请重新预估。' } })
    return route.fulfill({ json: { task: finishedTask, balance: 255.25, orderId: 'ord_requoted', alreadyDone: false } })
  })
  await openCanvas(page)
  await expandComposer(page)
  await fillPrompt(page, '图片描述', '海边的咖啡店')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '¥0.50 · 生成', exact: true }).click()
  await page.getByRole('dialog', { name: '确认生成图片', exact: true }).getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '确认生成图片', exact: true })).not.toBeVisible()
  await expect(page.getByText('图片价格已更新，请重新预估。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '恢复原请求', exact: true })).not.toBeVisible()
  await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeDisabled()
  await expect(page.locator('.react-flow__node')).toHaveCount(1)
  await expect.poll(() => catalogReads).toBeGreaterThanOrEqual(2)
  expect(requests).toHaveLength(1)
  await expect(page.getByRole('link', { name: '余额 ¥ 256.00', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByText('图片价格已更新，请重新预估。', { exact: true })).not.toBeVisible()
  await page.getByRole('button', { name: '¥0.75 · 生成', exact: true }).click()
  expect(requests).toHaveLength(1)
  await page.getByRole('dialog', { name: '确认生成图片', exact: true }).getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '确认生成图片', exact: true })).not.toBeVisible()
  expect(requests).toHaveLength(2)
  expect(requests[1].clientRequestId).not.toBe(requests[0].clientRequestId)
  expect(requests[1].pricingRevision).toBe('price_2')
})

test('an unavailable image configuration receipt leaves no paid task or locked pending reservation', async ({ page }) => {
  await mockCanvas(page)
  let catalogReads = 0
  let creations = 0
  await page.route('**/api/v1/client/images/catalog', route => { catalogReads += 1; return route.fallback() })
  await page.route('**/api/v1/client/images/tasks', route => {
    creations += 1
    return route.fulfill({ status: 503, json: { code: 'IMAGE_UNAVAILABLE', message: '图片配置暂不可用，请重新预估。' } })
  })
  await openCanvas(page)
  await expandComposer(page)
  await fillPrompt(page, '图片描述', '海边的咖啡店')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '¥0.50 · 生成', exact: true }).click()
  await page.getByRole('dialog', { name: '确认生成图片', exact: true }).getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '确认生成图片', exact: true })).not.toBeVisible()
  await expect(page.getByText('图片配置暂不可用，请重新预估。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '恢复原请求', exact: true })).not.toBeVisible()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeDisabled()
  await expect(page.locator('.react-flow__node')).toHaveCount(1)
  await expect.poll(() => catalogReads).toBeGreaterThanOrEqual(2)
  await expect(page.getByRole('link', { name: '余额 ¥ 256.00', exact: true })).toBeVisible()
  expect(creations).toBe(1)
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByText('图片配置暂不可用，请重新预估。', { exact: true })).not.toBeVisible()
  await expect(page.getByRole('button', { name: '¥0.50 · 生成', exact: true })).toBeEnabled()
  expect(creations).toBe(1)
})

test('canvas revision conflicts preserve the remote version until the user explicitly reloads it', async ({ page }) => {
  await mockCanvas(page, { conflict: true })
  await openCanvas(page)
  await page.locator('.react-flow__node[data-id="node_asset"] .image-canvas-node-caption').click()
  await page.getByRole('button', { name: '向右移动选中内容', exact: true }).click()
  await expect(page.getByRole('button', { name: '读取最新画布', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '向右移动选中内容', exact: true })).toBeDisabled()
  page.once('dialog', dialog => { void dialog.accept() })
  await page.getByRole('button', { name: '读取最新画布', exact: true }).click()
  await expect(page.getByRole('button', { name: '读取最新画布', exact: true })).not.toBeVisible()
  await expect(page.locator('.react-flow__node[data-id="node_asset"]')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 192, 48)')
})

test('cancelled canvas uploads and unavailable image models cannot create paid tasks', async ({ page }) => {
  const fixture = await mockCanvas(page, { unavailable: true })
  await openCanvas(page)
  await expandComposer(page)
  await fillPrompt(page, '图片描述', '准备好的画面')
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeDisabled()
  await page.getByLabel('选择画布图片文件', { exact: true }).setInputFiles({ name: '准备图片.png', mimeType: 'image/png', buffer: png })
  const dialog = page.getByRole('dialog', { name: '上传图片到画布', exact: true })
  await expect(dialog).toContainText('准备图片.png')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(fixture.writes).toEqual([])
})

test('an image can be offered to video creation without replacing its draft until confirmation', async ({ page }) => {
  const fixture = await mockCanvas(page)
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '保留我的视频提示词')
  await page.getByRole('link', { name: 'AI-Image', exact: true }).click()
  await expect(page.getByRole('heading', { name: '图片画布', exact: true })).toBeVisible()
  await page.locator('.react-flow__node[data-id="node_asset"] .image-canvas-node-caption').click()
  await page.getByRole('button', { name: '用图片生成视频', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '使用这张图片创作视频', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '保留视频草稿', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('保留我的视频提示词')
  expect(fixture.writes).toEqual([])
})

test('failed image nodes show the server failure reason and keep the original task', async ({ page }) => {
  const fixture = await mockCanvas(page, { empty: true })
  await page.route('**/api/v1/client/projects/prj_1/canvas', route => route.fulfill({ json: {
    projectId: 'prj_1', revision: 0, nodes: [{ ...originalNode, assetId: undefined, taskId: finishedTask.id }],
    viewport: { x: 0, y: 0, zoom: 1 }, draft: { prompt: '', modelId: 'image_flare', size: '1024x1024', quality: 'low' },
  } }))
  await page.route('**/api/v1/client/images/tasks/tsk_image_fixture', route => route.fulfill({ json: {
    ...finishedTask, status: '失败', results: [], deliveryStatus: 'not_ready', failureReason: '图片未生成，费用已退回。',
  } }))
  await openCanvas(page)
  await expect(page.locator('.image-canvas-node-error')).toHaveText('图片未生成，费用已退回。')
  await expect(page.getByText('生成失败', { exact: true })).toBeVisible()
  expect(fixture.writes).toEqual([])
})

test('selected canvas actions stay on one desktop row and remain contained on phones', async ({ page }) => {
  await mockCanvas(page)
  await openCanvas(page)
  await page.locator('.image-canvas-node-caption').click()
  const toolbar = page.locator('.image-canvas-selection-tools')
  await expect(toolbar).toBeVisible()
  const boxes = await toolbar.getByRole('button').evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect()
    return { x: box.x, y: box.y, right: box.right, bottom: box.bottom }
  }))
  const outer = await toolbar.boundingBox()
  expect(outer).not.toBeNull()
  if (page.viewportSize()!.width >= 1024) expect(new Set(boxes.map(box => box.y)).size).toBe(1)
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(outer!.x)
    expect(box.right).toBeLessThanOrEqual(outer!.x + outer!.width)
    expect(box.bottom).toBeLessThanOrEqual(outer!.y + outer!.height)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(page.viewportSize()!.width)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width)
})

test('image model choices show prices, persist the selected model and explain reference incompatibility', async ({ page }) => {
  const fixture = await mockCanvas(page)
  await page.route('**/api/v1/client/images/catalog', route => route.fulfill({ json: {
    available: true, pricingRevision: 'price_1', maxCount: 1, maxReferences: 4,
    models: ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'].map(id => ({ id, name: id, sizes: ['1024x1024', '1536x1024'], qualities: ['low', 'high'], supportsReference: id === 'gpt-image-2.6-flare', prices: [{ size: '1536x1024', quality: 'low', pricePerImage: .05 }] })),
  } }))
  await openCanvas(page)
  await expandComposer(page)
  await page.getByRole('combobox', { name: '图片模型', exact: true }).click()
  await expect(page.getByRole('option')).toHaveCount(5)
  await expect(page.getByRole('option').first()).toContainText('¥0.05／张')
  await page.getByRole('option', { name: 'gpt-image-2.6-flare', exact: false }).click()
  await fillPrompt(page, '图片描述', '测试模型与参考图')
  await page.locator('.image-canvas-node-caption').click()
  await page.getByRole('button', { name: '将图片用作参考', exact: true }).click()
  await page.getByRole('combobox', { name: '图片模型', exact: true }).click()
  await page.getByRole('option', { name: 'gpt-image-2.6-sunburst', exact: false }).click()
  await expect(page.getByText('当前模型仅支持文生图', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '清空参考图', exact: true }).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await expect.poll(() => fixture.getDocument().draft?.modelId).toBe('gpt-image-2.6-sunburst')
  await expect.poll(() => fixture.getDocument().draft?.size).toBe('1536x1024')
  await page.reload()
  await expandComposer(page)
  await expect(page.getByRole('combobox', { name: '图片模型', exact: true })).toContainText('gpt-image-2.6-sunburst')
  expect(fixture.writes).toEqual([])
})

test('image parameters offer only priced combinations and reset quality when size changes', async ({ page }) => {
  await mockCanvas(page)
  await page.route('**/api/v1/client/images/catalog', route => route.fulfill({ json: {
    available: true, pricingRevision: 'price_1', maxCount: 1, maxReferences: 4,
    models: [{ id: 'image_flare', name: 'GPT Image 2.6 Flare', sizes: ['1024x1024', '1536x1024', '1024x1536'], qualities: ['low', 'high', 'auto'], supportsReference: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: .05 }, { size: '1536x1024', quality: 'high', pricePerImage: .1 }] }],
  } }))
  await openCanvas(page)
  await expandComposer(page)
  await page.getByRole('button', { name: '1024 × 1024 · 低', exact: true }).click()
  await page.getByRole('combobox', { name: '图片尺寸', exact: true }).click()
  await expect(page.getByRole('option')).toHaveCount(2)
  await page.getByRole('option', { name: '1536 × 1024', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '画质', exact: true })).toContainText('高')
  await page.getByRole('combobox', { name: '画质', exact: true }).click()
  await expect(page.getByRole('option')).toHaveCount(1)
  await expect(page.getByRole('option')).toContainText('高')
})

test('reference import requires confirmation without adding a node; canvas import retains its source project', async ({ page }) => {
  const fixture = await mockCanvas(page, { empty: true })
  await page.route('**/api/v1/client/projects/prj_1/assets?*', route => route.fulfill({ json: { items: [{ id: 'asset_canvas', name: '画布图片.png', type: 'image', url: '/api/v1/client/assets/asset_canvas' }] } }))
  await page.goto('/app/create/image?project=prj_1&fromAsset=asset_canvas&assetAction=reference')
  const dialog = page.getByRole('dialog', { name: '将资产用作参考图片', exact: true })
  await expect(dialog.getByRole('img')).toBeVisible()
  expect(fixture.getDocument().nodes).toEqual([])
  await dialog.getByRole('button', { name: '确认用作参考', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect.poll(() => fixture.getDocument().draft?.sourceMeta?.refs?.length).toBe(1)
  expect(fixture.getDocument().nodes).toEqual([])
  await expect(page.getByRole('img', { name: '参考图片 1', exact: true })).toBeVisible()
  await page.goto('/app/create/image?project=prj_1&fromAsset=asset_canvas&assetAction=canvas')
  await page.getByRole('dialog', { name: '添加资产到画布', exact: true }).getByRole('button', { name: '添加到画布', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes[0]?.assetId).toBe('asset_canvas')
  await expect.poll(() => fixture.getDocument().nodes[0]?.assetProjectId).toBe('prj_1')
  await page.locator('.image-canvas-node-caption').click()
  await page.getByRole('button', { name: '查看图片所在资产', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/assets\?project=prj_1&keyword=/)
  expect(fixture.writes).toEqual([])
})

test('missing or unowned asset deep links cannot add a canvas image', async ({ page }) => {
  const fixture = await mockCanvas(page, { empty: true })
  await page.route('**/api/v1/client/projects/prj_1/assets?*', route => route.fulfill({ json: { items: [] } }))
  await page.goto('/app/create/image?project=prj_1&fromAsset=asset_other')
  const dialog = page.getByRole('dialog', { name: '添加资产到画布', exact: true })
  await expect(dialog.getByRole('alert')).toContainText('这个项目中没有可用的对应图片')
  await expect(dialog.getByRole('button', { name: '添加到画布', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page).not.toHaveURL(/fromAsset=/)
  expect(fixture.getDocument().nodes).toEqual([])
})

test('canvas text can be edited in place and undone without creating another node', async ({ page }) => {
  const fixture = await mockCanvas(page, { empty: true })
  await openCanvas(page)
  await page.getByRole('button', { name: '添加文本', exact: true }).click()
  await page.getByLabel('文本内容', { exact: true }).fill('第一版提示词')
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await page.getByRole('button', { name: '编辑文本', exact: true }).click()
  await page.getByLabel('文本内容', { exact: true }).fill('修改后的提示词')
  await page.getByRole('button', { name: '保存文本', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes[0]?.text).toBe('修改后的提示词')
  expect(fixture.getDocument().nodes).toHaveLength(1)
  await page.getByRole('button', { name: '撤销画布操作', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes[0]?.text).toBe('第一版提示词')
  expect(fixture.getDocument().nodes).toHaveLength(1)
})

test('canvas project and asset controls keep separate rows from the title on a compact desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await mockCanvas(page)
  await openCanvas(page)
  const title = await page.getByRole('heading', { name: '图片画布', exact: true }).boundingBox()
  const project = await page.getByRole('combobox', { name: '画布项目', exact: true }).boundingBox()
  const assets = await page.getByRole('button', { name: '项目资产', exact: true }).boundingBox()
  expect(project!.y).toBeGreaterThanOrEqual(title!.y + title!.height)
  expect(assets!.x).toBeGreaterThanOrEqual(project!.x + project!.width)
  expect(assets!.x + assets!.width).toBeLessThanOrEqual(1024)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024)
})

test('server asset provenance merges without losing edits during a save or causing a save loop', async ({ page }) => {
  const fixture = await mockCanvas(page)
  let stored = fixture.getDocument()
  let releaseFirst: () => void = () => undefined
  const firstResponse = new Promise<void>(resolve => { releaseFirst = resolve })
  const writes: typeof stored[] = []
  await page.route('**/api/v1/client/projects/prj_1/canvas', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: stored })
    const body = route.request().postDataJSON()
    writes.push(body)
    if (writes.length === 1) await firstResponse
    expect(body.expectedRevision).toBe(stored.revision)
    stored = { ...body, revision: stored.revision + 1, nodes: body.nodes.map((node: CanvasItem) => ({ ...node, assetProjectId: 'prj_source' })), draft: { ...body.draft, sourceMeta: {} } }
    return route.fulfill({ json: stored })
  })
  await openCanvas(page)
  await page.locator('.image-canvas-node-caption').click()
  await page.getByRole('button', { name: '向右移动选中内容', exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  await page.getByRole('button', { name: '向右移动选中内容', exact: true }).click()
  releaseFirst()
  await expect.poll(() => stored.nodes[0]?.x).toBe(160)
  await expect(page.locator('.image-canvas-save-state')).toHaveText('已保存')
  expect(writes[1]?.nodes[0]?.assetProjectId).toBe('prj_source')
  await page.waitForTimeout(1200)
  expect(writes).toHaveLength(2)
  await page.getByRole('button', { name: '查看图片所在资产', exact: true }).click()
  await expect(page).toHaveURL(/project=prj_source/)
})

test('returning to a saved canvas through client navigation uses its current server revision', async ({ page }) => {
  const fixture = await mockCanvas(page)
  await openCanvas(page)
  const node = page.locator('.react-flow__node[data-id="node_asset"]')
  await node.locator('.image-canvas-node-caption').click()
  await page.getByRole('button', { name: '向右移动选中内容', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes[0]?.x).toBe(128)
  await expect(page.locator('.image-canvas-save-state')).toHaveText('已保存')
  if (page.viewportSize()!.width < 768) await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  await page.getByRole('link', { name: '任务', exact: true }).click()
  await expect(page.getByRole('heading', { name: '任务', exact: true })).toBeVisible()
  await page.goBack()
  await expect.poll(() => node.evaluate(element => element.style.transform)).toContain('128px')
  await node.locator('.image-canvas-node-caption').click()
  await page.getByRole('button', { name: '向右移动选中内容', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes[0]?.x).toBe(160)
  await expect(page.locator('.image-canvas-save-state')).toHaveText('已保存')
  await expect(page.getByRole('button', { name: '读取最新画布', exact: true })).not.toBeVisible()
})

test('visual image canvas work area keeps media, project controls and the composer within the viewport', async ({ page }) => {
  await mockCanvas(page)
  await openCanvas(page)
  await expect(page.getByRole('img', { name: '画布图片', exact: true })).toBeVisible()
  await expect(page.locator('.image-canvas-save-state')).toHaveText('已保存')
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('client-image-canvas.png', { animations: 'disabled' })
})

test('visual image generation confirmation shows the selected model, parameters and real quote', async ({ page }) => {
  await mockCanvas(page)
  await openCanvas(page)
  await expandComposer(page)
  await fillPrompt(page, '图片描述', '清晨的海边咖啡店，阳光穿过玻璃窗。')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '¥0.50 · 生成', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '确认生成图片', exact: true })).toBeVisible()
  await expect(page.locator('.image-canvas-save-state')).toHaveText('已保存')
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('client-image-confirmation.png', { animations: 'disabled' })
})

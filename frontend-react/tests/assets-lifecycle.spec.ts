import { canvasAction } from './canvas-actions'
import { expect, test, type Page } from '@playwright/test'
import { fillPrompt, fixtureTask, mockApi } from './fixtures'
import type { CanvasDocument, CanvasItem } from '../src/features/image-canvas/types'
import { QueryClient } from '@tanstack/react-query'
import { refreshAssetQueries } from '../src/lib/asset-invalidation'
import { incomingCanvasContext, newVideoContext } from '../src/features/create/canvas-context'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const asset = { id: 'asset_shared', name: '参考海岸.png', type: 'image', url: '/api/v1/client/assets/asset_shared', sourceTask: 'tsk_image_origin', size: '1 KB', time: '' }
const baseNode: CanvasItem = { id: 'node_source', type: 'image', x: 96, y: 48, width: 256, height: 312, assetId: asset.id, assetProjectId: 'prj_source', text: asset.name }
const imageTask = { id: 'tsk_image_origin', kind: 'image', title: '原图版本', prompt: '@图片1 海岸清晨', status: '已完成', progress: 100, cost: .05, projectId: 'prj_1', deliveryStatus: 'ready', downloadUrl: '/api/v1/mock-image', imageParams: { modelId: 'image_flare', modelCode: 'gpt-image-flare', size: '1024x1024', quality: 'low', count: 1, sourceMeta: { refs: [{ type: 'asset', id: asset.id }] } }, results: [{ id: 'result_img', url: '/api/v1/mock-image', downloadUrl: '/api/v1/mock-image', mimeType: 'image/png', width: 1024, height: 1024 }] }
const videoTask = { ...fixtureTask, id: 'tsk_video_history', kind: 'video', projectId: 'prj_1', title: '未存资产的视频', prompt: '镜头向海岸推进', modelId: 'model_h3', durationSeconds: 6, aspectRatio: '16:9', deliveryStatus: 'ready', downloadUrl: '/api/v1/mock-video', sourceMeta: { refs: [{ type: 'asset', id: asset.id }] } }

async function lifecycle(page: Page, options?: { nodes?: CanvasItem[]; saveFailure?: boolean; prompt?: string }) {
  await mockApi(page)
  let canvas: CanvasDocument = { projectId: 'prj_1', revision: 0, nodes: options?.nodes || [baseNode], viewport: { x: 0, y: 0, zoom: 1 }, draft: { prompt: options?.prompt || '', modelId: 'image_flare', size: '1024x1024', quality: 'low' } }
  const writes: Array<{ path: string; body: Record<string, unknown> }> = []
  const histories: string[] = []
  const saved: CanvasDocument[] = []
  const details = new Map<string, Record<string, unknown>>([[imageTask.id, imageTask], [videoTask.id, videoTask]])
  await page.route('**/api/v1/client/projects?*', route => route.fulfill({ json: { currentProjectId: 'prj_1', items: [{ id: 'prj_1', name: '当前制作项目', trashed: false, fileCount: 1 }, { id: 'prj_source', name: '真实来源项目', trashed: false, fileCount: 1 }] } }))
  await page.route('**/api/v1/client/projects/*/assets*', route => route.fulfill({ json: { items: [asset] } }))
  await page.route('**/api/v1/client/assets/asset_shared', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/mock-image', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/mock-video', route => route.fulfill({ body: png, contentType: 'video/mp4' }))
  await page.route('**/api/v1/client/projects/prj_1/canvas', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: canvas })
    const body = route.request().postDataJSON()
    if (options?.saveFailure) return route.fulfill({ status: 503, json: { message: '画布保存暂不可用' } })
    expect(body.expectedRevision).toBe(canvas.revision)
    canvas = { ...canvas, revision: canvas.revision + 1, nodes: body.nodes, viewport: body.viewport, draft: body.draft }
    saved.push(canvas)
    return route.fulfill({ json: canvas })
  })
  await page.route('**/api/v1/client/images/catalog', route => route.fulfill({ json: { available: true, pricingRevision: 'price_1', maxCount: 1, maxReferences: 4, models: [{ id: 'image_flare', name: 'Flare', sizes: ['1024x1024'], qualities: ['low'], supportsReference: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: .05 }] }] } }))
  await page.route('**/api/v1/client/tasks?*', route => { histories.push(new URL(route.request().url()).searchParams.get('projectId') || ''); return route.fulfill({ json: { items: [imageTask, videoTask], total: 2, page: 1, pageSize: 12, counts: {} } }) })
  await page.route('**/api/v1/client/tasks/*', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!
    if (route.request().method() !== 'GET') return route.fallback()
    return details.has(id) ? route.fulfill({ json: details.get(id) }) : route.fallback()
  })
  await page.route('**/api/v1/client/images/tasks/*', route => route.fulfill({ json: details.get(new URL(route.request().url()).pathname.split('/').at(-1)!) || imageTask }))
  await page.route('**/api/v1/client/images/estimate', route => { writes.push({ path: 'image-quote', body: route.request().postDataJSON() }); return route.fulfill({ json: { available: true, pricingRevision: 'price_1', billing: { estimatedTotal: .05 }, selection: {} } }) })
  await page.route('**/api/v1/client/images/tasks', route => {
    const body = route.request().postDataJSON(); writes.push({ path: 'image-create', body })
    const task = { ...imageTask, id: 'tsk_image_variant', title: '新图版本', canvasContext: body.canvasContext }
    details.set(task.id, task)
    return route.fulfill({ json: { task } })
  })
  await page.route('**/api/v1/client/tasks', route => {
    if (route.request().method() !== 'POST') return route.fallback()
    const body = route.request().postDataJSON(); writes.push({ path: 'video-create', body })
    const context = body.canvasContext
    const task = { ...videoTask, id: 'tsk_video_created', title: body.title, prompt: body.prompt, canvasContext: context }
    details.set(task.id, task)
    if (context) canvas = { ...canvas, revision: canvas.revision + 1, nodes: [...canvas.nodes, { id: context.nodeId, type: 'video', taskId: task.id, sourceNodeId: context.sourceNodeId, groupId: context.groupId, isGroupOutput: true, text: task.title, x: 400, y: 48, width: 256, height: 312 }] }
    return route.fulfill({ json: { task } })
  })
  return { writes, histories, saved, document: () => canvas }
}

async function openCanvas(page: Page, suffix = '') {
  await page.goto('/app/create/image?project=prj_1' + suffix)
  await expect(page.getByRole('heading', { name: '图片画布', exact: true, includeHidden: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '画布项目', exact: true, includeHidden: true })).toContainText('当前制作项目')
}

test('asset panel and picker locate shared identity; only explicit duplicate places another instance', async ({ page }) => {
  const fixture = await lifecycle(page)
  await openCanvas(page)
  await page.getByRole('button', { name: '查看此图片资产 参考海岸.png', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '项目资产展示' })
  await expect(panel).toContainText('真实来源项目')
  await panel.getByRole('button', { name: '定位画布 参考海岸.png', exact: true }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(1)
  await page.getByRole('button', { name: '从资产添加图片', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '添加项目资产到画布', exact: true })
  await picker.getByRole('button', { name: '参考海岸.png', exact: true }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(1)
  await page.getByRole('button', { name: '查看此图片资产 参考海岸.png', exact: true }).click()
  await panel.getByRole('button', { name: '再放一份 参考海岸.png', exact: true }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(2)
  await expect.poll(() => fixture.document().nodes.length).toBe(2)
  expect(fixture.document().nodes.every(node => node.assetId === asset.id && node.assetProjectId === 'prj_source')).toBe(true)
  expect(fixture.document().nodes.every(node => node.taskId === imageTask.id)).toBe(true)
  expect(fixture.writes).toEqual([])
})

test('asset deep link locates an already placed asset without adding a node', async ({ page }) => {
  const fixture = await lifecycle(page)
  await openCanvas(page, '&fromAsset=asset_shared&assetAction=canvas')
  const dialog = page.getByRole('dialog', { name: '添加资产到画布', exact: true })
  await dialog.getByRole('button', { name: '添加到画布', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.locator('.react-flow__node')).toHaveCount(1)
  expect(fixture.document().nodes).toHaveLength(1)
  expect(fixture.writes).toEqual([])
})

test('saved assets remain usable when their source task detail has been removed', async ({ page }) => {
  await lifecycle(page)
  await page.route('**/api/v1/client/images/tasks/tsk_image_origin', route => route.fulfill({ status: 404, json: { message: '来源任务已移除' } }))
  await openCanvas(page, '&fromAsset=asset_shared&assetAction=canvas')
  await page.getByRole('dialog', { name: '添加资产到画布', exact: true }).getByRole('button', { name: '添加到画布', exact: true }).click()
  await expect(page.locator('.image-canvas-node-media').getByRole('img', { name: asset.name, exact: true })).toBeVisible()
  await page.getByRole('button', { name: `查看来源与版本 ${asset.name}`, exact: true }).click()
  await expect(page.getByRole('dialog', { name: '来源与版本', exact: true })).toContainText('来源任务已移除')
})

test('project history recovers an unsaved video with actual source and parameters', async ({ page }) => {
  const fixture = await lifecycle(page, { nodes: [] })
  await openCanvas(page)
  await page.getByRole('button', { name: '项目资产', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '项目资产展示' })
  await panel.getByRole('button', { name: '生成记录', exact: true }).click()
  await expect(panel).toContainText('当前制作项目')
  const task = panel.locator('article').filter({ hasText: videoTask.title })
  await expect(task).toContainText('未存资产')
  await task.getByRole('button', { name: '放到画布', exact: true }).click()
  const node = page.locator('.react-flow__node').filter({ hasText: videoTask.title })
  await expect(node.locator('video')).toHaveCount(1)
  await node.getByRole('button', { name: `查看来源与版本 ${videoTask.title}`, exact: true }).click()
  const info = page.getByRole('dialog', { name: '来源与版本', exact: true })
  await expect(info).toContainText('model_h3')
  await expect(info).toContainText('6 秒')
  await expect(info).toContainText('镜头向海岸推进')
  await expect(info.getByRole('img', { name: '实际参考图 1' })).toBeVisible()
  expect(fixture.histories).toEqual(['prj_1'])
  expect(fixture.writes).toEqual([])
})

test('version regeneration keeps current output until an explicit selection after quote and confirmation', async ({ page }) => {
  const fixture = await lifecycle(page, { nodes: [{ ...baseNode, assetId: undefined, taskId: imageTask.id, text: imageTask.title, groupId: 'group_original', isGroupOutput: true }] })
  await openCanvas(page)
  await page.getByRole('button', { name: `查看来源与版本 ${imageTask.title}`, exact: true }).click()
  const info = page.getByRole('dialog', { name: '来源与版本', exact: true })
  await expect(info).toContainText('gpt-image-flare')
  await info.getByRole('button', { name: '再生成一个版本', exact: true }).click()
  await expect(page.getByLabel('图片描述', { exact: true })).toHaveValue(imageTask.prompt)
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '¥0.05 · 生成', exact: true }).click()
  expect(fixture.writes.filter(item => item.path === 'image-create')).toHaveLength(0)
  await page.getByRole('dialog', { name: '确认生成图片', exact: true }).getByRole('button', { name: '确认生成', exact: true }).click()
  const newNode = page.locator('.react-flow__node').filter({ hasText: '新图版本' })
  await expect(newNode).toContainText('候选版本')
  expect(fixture.writes.find(item => item.path === 'image-create')?.body.canvasContext).toMatchObject({ projectId: 'prj_1', sourceNodeId: 'node_source', groupId: 'group_original' })
  await expect.poll(() => fixture.document().nodes.filter(node => node.isGroupOutput).map(node => node.id)).toEqual(['node_source'])
  await page.screenshot({ path: test.info().outputPath('generated-version-controls-review.png'), animations: 'disabled' })
  await newNode.getByRole('button', { name: '查看来源与版本 新图版本', exact: true }).click()
  await info.getByRole('button', { name: '选为当前输出', exact: true }).click()
  await expect.poll(() => fixture.document().nodes.filter(node => node.isGroupOutput).map(node => node.taskId)).toEqual(['tsk_image_variant'])
})

test('image to video carries project and source through final confirmation and returns to the latest canvas', async ({ page }) => {
  const fixture = await lifecycle(page)
  await openCanvas(page)
  await page.locator('.image-canvas-node-caption').click()
  await canvasAction(page, '向右移动选中内容')
  await canvasAction(page, '用图片生成视频')
  const transfer = page.getByRole('dialog', { name: '使用这张图片创作视频', exact: true })
  await expect(transfer).toBeVisible()
  expect(fixture.document().nodes[0].x).toBe(128)
  await transfer.getByRole('button', { name: '应用参考图片', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '视频项目', exact: true })).toContainText('当前制作项目')
  await fillPrompt(page, '画面描述', '海岸镜头缓缓向前')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  expect(fixture.writes.filter(item => item.path === 'video-create')).toHaveLength(0)
  await page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true }).getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page.getByRole('heading', { name: '图片画布', exact: true, includeHidden: true })).toBeVisible()
  const created = fixture.writes.find(item => item.path === 'video-create')?.body
  expect(created).toMatchObject({ projectId: 'prj_1', modeId: 'mode_multi', canvasContext: { projectId: 'prj_1', sourceNodeId: 'node_source' }, sourceMeta: { refs: [{ type: 'asset', id: asset.id }] } })
  await expect(page.locator('.react-flow__node').filter({ hasText: '海岸镜头缓缓向前' }).locator('video')).toHaveCount(1)
  expect(fixture.document().nodes).toHaveLength(2)
  expect(fixture.document().nodes[0].x).toBe(128)
})

test('a failed canvas flush never leaves for video creation', async ({ page }) => {
  const fixture = await lifecycle(page, { saveFailure: true })
  await openCanvas(page)
  await page.locator('.image-canvas-node-caption').click()
  await canvasAction(page, '向右移动选中内容')
  await canvasAction(page, '用图片生成视频')
  await expect(page.getByText('画布未保存，请重试后再创作视频', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/app\/create\/image/)
  expect(fixture.writes).toEqual([])
})

test('an image success response without a task identity preserves its original pending request', async ({ page }) => {
  await lifecycle(page, { nodes: [] })
  await page.route('**/api/v1/client/images/tasks', route => route.fulfill({ status: 201, json: { task: {} } }))
  await openCanvas(page)
  const expand = page.getByRole('button', { name: '展开图片创作栏', exact: true })
  if (await expand.isVisible()) await expand.click()
  await fillPrompt(page, '图片描述', '海岸清晨')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '¥0.05 · 生成', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: '确认生成图片', exact: true })
  await confirm.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(confirm.getByRole('button', { name: '取消', exact: true })).toBeEnabled()
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByRole('button', { name: '恢复原请求', exact: true })).toBeVisible()
  await expect(page.locator('.image-canvas-node')).toContainText('正在核对提交')
})

test('saving from task detail refreshes an already cached canvas asset panel immediately', async ({ page }) => {
  await lifecycle(page)
  let stored = false
  let reads = 0
  await page.route('**/api/v1/client/projects/prj_1/assets*', route => { reads++; return route.fulfill({ json: { items: stored ? [asset, { ...asset, id: 'asset_new', name: '任务详情刚保存.png' }] : [asset] } }) })
  await page.route('**/api/v1/client/assets/asset_new', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/tasks/tsk_image_origin/save-to-project', route => {
    expect(route.request().postDataJSON()).toEqual({ projectId: 'prj_1', folderPath: ['资产', '素材'] })
    stored = true
    return route.fulfill({ json: { asset: { id: 'asset_new' }, path: ['资产', '素材'] } })
  })
  await openCanvas(page)
  await page.getByRole('button', { name: '项目资产', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '项目资产展示' })
  await expect(panel).toContainText('参考海岸.png')
  await panel.getByRole('button', { name: '生成记录', exact: true }).click()
  await panel.getByRole('button', { name: '全部项目任务', exact: true }).click()
  await page.getByRole('link', { name: '查看 原图版本', exact: true }).click()
  await page.getByRole('button', { name: '保存到资产', exact: true }).click()
  const save = page.getByRole('dialog', { name: '保存到资产', exact: true })
  await save.getByRole('button', { name: '保存图片', exact: true }).click()
  await expect(save).not.toBeVisible()
  await page.getByRole('link', { name: '在画布中查看', exact: true }).click()
  await expect(page.getByRole('heading', { name: '图片画布', exact: true, includeHidden: true })).toBeVisible()
  const recovery = page.getByRole('dialog', { name: '将任务结果放到画布', exact: true })
  await expect(recovery).toBeVisible()
  await recovery.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '项目资产', exact: true }).click()
  await expect(panel).toContainText('任务详情刚保存.png')
  expect(reads).toBeGreaterThan(1)
})

test('asset cache refresh invalidates every saved-result entry without changing other projects', async () => {
  const client = new QueryClient()
  const affected = [['project-nodes', 'prj_1', '资产'], ['project-search', 'prj_1', '图'], ['project-tree', 'prj_1'], ['creation-asset-picker', 'prj_1', ''], ['canvas-project-assets', 'prj_1'], ['canvas-project-tasks', 'prj_1', 1], ['canvas-import-asset', 'prj_1', 'asset_1'], ['projects'], ['storage'], ['tasks', 'image'], ['task', 'tsk_one'], ['image-task', 'tsk_one']]
  for (const key of affected) client.setQueryData(key, { existing: true })
  client.setQueryData(['canvas-project-assets', 'prj_other'], { existing: true })
  await refreshAssetQueries(client, 'prj_1', 'tsk_one')
  for (const key of affected) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
  expect(client.getQueryState(['canvas-project-assets', 'prj_other'])?.isInvalidated).toBe(false)
  client.clear()
})

test('video context validates imported identity and gives task retries a distinct output node', () => {
  const source = incomingCanvasContext(new URLSearchParams({ project: 'prj_1', canvasNode: 'node_next', sourceNode: 'node_source', group: 'group_1' }))!
  expect(source).toEqual({ projectId: 'prj_1', nodeId: 'node_next', sourceNodeId: 'node_source', groupId: 'group_1' })
  expect(incomingCanvasContext(new URLSearchParams({ project: '../other', canvasNode: 'node_next' }))).toBeUndefined()
  expect(incomingCanvasContext(new URLSearchParams({ project: 'prj_1' }))).toBeUndefined()
  const next = newVideoContext('prj_1', source)
  expect(next.nodeId).not.toBe(source.nodeId)
  expect(next).toMatchObject({ projectId: 'prj_1', sourceNodeId: source.nodeId, groupId: source.groupId })
})

test('visual project history uses the existing compact canvas controls', async ({ page }) => {
  await lifecycle(page, { nodes: [{ ...baseNode, taskId: imageTask.id, groupId: 'group_original', isGroupOutput: true }] })
  await openCanvas(page)
  await page.getByRole('button', { name: '项目资产', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '项目资产展示' })
  await panel.getByRole('button', { name: '生成记录', exact: true }).click()
  await expect(panel).toContainText(videoTask.title)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: test.info().outputPath('client-image-canvas-history-review.png'), animations: 'disabled' })
  await expect(page).toHaveScreenshot('client-image-canvas-history.png', { animations: 'disabled' })
})

test('visual actual generation source shows its saved parameters and references', async ({ page }) => {
  await lifecycle(page, { nodes: [{ ...baseNode, taskId: imageTask.id, groupId: 'group_original', isGroupOutput: true }] })
  await openCanvas(page)
  await page.getByRole('button', { name: `查看来源与版本 ${asset.name}`, exact: true }).click()
  await expect(page.getByRole('dialog', { name: '来源与版本', exact: true })).toContainText('gpt-image-flare')
  await expect(page.getByRole('img', { name: '实际参考图 1', exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('client-image-canvas-source-review.png'), animations: 'disabled' })
  await expect(page).toHaveScreenshot('client-image-canvas-source.png', { animations: 'disabled' })
})

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test(`mobile ${viewport.width} canvas asset panel keeps references reachable above an unchanged composer`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const fixture = await lifecycle(page)
    await openCanvas(page)
    const expand = page.getByRole('button', { name: '展开图片创作栏', exact: true })
    if (await expand.isVisible()) await expand.click()
    await fillPrompt(page, '图片描述', '保留正在编辑的提示词')
    await expect(page.getByRole('button', { name: '选择工具', exact: true })).not.toBeVisible()
    await expect(page.getByRole('button', { name: '适应全部图片', exact: true })).not.toBeVisible()
    await page.getByRole('button', { name: '项目资产', exact: true }).click()
    const panel = page.getByRole('complementary', { name: '项目资产展示' })
    await expect(panel.getByRole('button', { name: '收起项目资产', exact: true })).toBeInViewport({ ratio: 1 })
    await panel.getByRole('button', { name: `用作参考 ${asset.name}`, exact: true }).click()
    await expect(panel).not.toBeVisible()
    await expect(page.getByLabel('图片描述', { exact: true })).toHaveValue('保留正在编辑的提示词')
    await expect.poll(() => fixture.document().draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: asset.id }])
    expect((await page.locator('.image-canvas-stage').boundingBox())!.height).toBeLessThan(320)
    await expect(page.getByRole('button', { name: '选择工具', exact: true })).not.toBeVisible()
    await page.getByRole('button', { name: '收起图片创作栏', exact: true }).click()
    await page.locator('.image-canvas-node-caption').click()
    const toolbar = page.getByLabel('选中内容操作', { exact: true })
    const box = await toolbar.boundingBox()
    expect(box!.height).toBeLessThanOrEqual(56)
    const buttons = await toolbar.getByRole('button').all()
    for (const button of buttons) await expect(button).toBeInViewport({ ratio: 1 })
    await page.getByRole('button', { name: '更多选中内容操作', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: '再放一份', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight }))).toEqual({ x: 0, y: 0 })
    expect(fixture.writes).toEqual([])
  })
}

for (const removed of [true, false]) {
  test(`image replay ${removed ? 'releases only the confirmed removed request' : 'retains an ordinary missing response'} without losing known nodes or its draft`, async ({ page }) => {
    const request = { nodeId: 'node_pending', request: { projectId: 'prj_1', modelId: 'image_flare', prompt: '保留图片草稿', title: '保留图片草稿', size: '1024x1024', quality: 'low', count: 1, clientRequestId: 'req_removed_image', pricingRevision: 'price_1' } }
    const known = { ...baseNode, taskId: imageTask.id }
    const fixture = await lifecycle(page, { prompt: '保留图片草稿', nodes: [known, { ...baseNode, id: request.nodeId, x: 400, assetId: undefined, clientRequestId: request.request.clientRequestId, text: '待核对占位' }] })
    const submissions: string[] = []
    await page.route('**/api/v1/client/images/tasks?*', route => route.fulfill({ json: { items: [] } }))
    await page.route('**/api/v1/client/images/tasks', route => {
      submissions.push(route.request().postDataJSON().clientRequestId)
      if (submissions.length > 1 && removed) return route.fallback()
      return route.fulfill({ status: removed ? 409 : 404, json: { code: removed ? 'TASK_REMOVED' : 'NOT_FOUND', message: removed ? '原任务已删除' : '暂时找不到任务' } })
    })
    await openCanvas(page)
    await page.evaluate(async value => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const open = indexedDB.open('sub2video-image-pending', 1); open.onupgradeneeded = () => open.result.createObjectStore('requests'); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error) })
      await new Promise<void>((resolve, reject) => { const tx = db.transaction('requests', 'readwrite'); tx.objectStore('requests').put(value, 'usr_fixture:prj_1'); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error) })
      db.close()
    }, request)
    await page.reload()
    await page.getByRole('button', { name: '恢复原请求', exact: true }).click()
    if (removed) {
      await expect(page.getByText('原任务已删除，原请求已核对；财务记录保留，可重新创作。', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '恢复原请求', exact: true })).not.toBeVisible()
      await expect.poll(() => fixture.document().nodes.map(node => node.id)).toEqual([known.id])
      const expand = page.getByRole('button', { name: '展开图片创作栏', exact: true })
      if (await expand.isVisible()) await expand.click()
      await expect(page.getByLabel('图片描述', { exact: true })).toHaveValue('保留图片草稿')
      await page.getByRole('button', { name: '预估费用', exact: true }).click()
      await page.getByRole('button', { name: '¥0.05 · 生成', exact: true }).click()
      expect(submissions).toEqual([request.request.clientRequestId])
      await page.getByRole('dialog', { name: '确认生成图片', exact: true }).getByRole('button', { name: '确认生成', exact: true }).click()
      await expect.poll(() => submissions.length).toBe(2)
      expect(submissions[1]).not.toBe(request.request.clientRequestId)
    } else {
      await expect(page.getByText('暂时找不到任务', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '恢复原请求', exact: true })).toBeVisible()
      await page.reload()
      await expect(page.getByRole('button', { name: '恢复原请求', exact: true })).toBeVisible()
      expect(fixture.document().nodes.map(node => node.id)).toEqual([known.id, request.nodeId])
      expect(submissions).toEqual([request.request.clientRequestId])
    }
  })

  test(`video replay ${removed ? 'releases only the confirmed removed request' : 'retains an ordinary missing response'} and keeps its editable draft`, async ({ page }) => {
    await lifecycle(page)
    const submissions: string[] = []
    const pending = { requestId: 'req_removed_video', payload: { projectId: 'prj_1', modeId: 'mode_text', durationSec: 6, resolution: '768p', aspectRatio: '16:9', generateAudio: false, title: '原始视频请求', prompt: '原始视频请求' } }
    await page.route('**/api/v1/client/tasks', route => {
      if (route.request().method() !== 'POST') return route.fallback()
      submissions.push(route.request().headers()['idempotency-key'])
      if (submissions.length > 1 && removed) return route.fallback()
      return route.fulfill({ status: removed ? 409 : 404, json: { code: removed ? 'TASK_REMOVED' : 'NOT_FOUND', message: removed ? '原任务已删除' : '暂时找不到任务' } })
    })
    await page.goto('/app/create')
    await fillPrompt(page, '画面描述', '保留视频草稿')
    await page.getByRole('link', { name: 'AI-Image', exact: true }).click()
    await expect(page.getByRole('heading', { name: '图片画布', exact: true })).toBeVisible()
    await page.evaluate(value => localStorage.setItem('sub2video.pending-creation.usr_fixture', JSON.stringify(value)), pending)
    await page.getByRole('link', { name: 'AI-Video', exact: true }).click()
    await page.getByRole('button', { name: '核对原请求', exact: true }).click()
    await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('保留视频草稿')
    if (removed) {
      await expect(page.getByText('原任务已删除，原请求已核对；财务记录保留，可重新创作。', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '核对原请求', exact: true })).not.toBeVisible()
      await page.getByRole('button', { name: '预估费用', exact: true }).click()
      await page.getByRole('button', { name: '生成视频', exact: true }).click()
      expect(submissions).toEqual([pending.requestId])
      await page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true }).getByRole('button', { name: '确认并生成', exact: true }).click()
      await expect.poll(() => submissions.length).toBe(2)
      expect(submissions[1]).not.toBe(pending.requestId)
    } else {
      await expect(page.getByText('暂时找不到任务', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '核对原请求', exact: true })).toBeVisible()
      await page.reload()
      await expect(page.getByRole('button', { name: '核对原请求', exact: true })).toBeVisible()
      expect(submissions).toEqual([pending.requestId])
    }
  })
}

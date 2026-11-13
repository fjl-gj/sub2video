import { expect, test, type Page } from '@playwright/test'
import { fillPrompt, mockApi } from './fixtures'
import type { AssetFile } from '../src/features/library/types'
import type { CanvasDocument, CanvasItem } from '../src/features/image-canvas/types'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const imageFile = { name: '参考图片.png', mimeType: 'image/png', buffer: png }
const source: CanvasItem = { id: 'node_asset', type: 'image', x: 96, y: 48, width: 256, height: 312, assetId: 'asset_canvas', assetProjectId: 'prj_1', text: '画布图片' }
const finished = { id: 'tsk_image_fixture', kind: 'image', title: '生成图片', prompt: '柔和的自然光', status: '已完成', progress: 100, cost: .05, projectId: 'prj_1', imageParams: { modelId: 'image_flare', size: '1024x1024', quality: 'low', count: 1 }, results: [{ id: 'result_1', url: '/api/v1/client/images/tasks/tsk_image_fixture/result', downloadUrl: '/api/v1/client/images/tasks/tsk_image_fixture/result?download=true', mimeType: 'image/png', width: 1024, height: 1024 }] }
const originalAsset: AssetFile = { id: 'asset_canvas', name: '画布图片.png', type: 'image', url: '/api/v1/client/assets/asset_canvas', size: '1 KB', time: '11-12 10:00' }

async function mockCompactCanvas(page: Page, options?: { task?: boolean; refs?: number; failUpload?: boolean }) {
  await mockApi(page)
  let document: CanvasDocument = { projectId: 'prj_1', revision: 0, nodes: [options?.task ? { ...source, assetId: undefined, assetProjectId: undefined, taskId: finished.id, text: finished.title } : source], viewport: { x: 0, y: 0, zoom: 1 }, draft: { prompt: '柔和的自然光', modelId: 'image_flare', size: '1024x1024', quality: 'low', sourceMeta: { refs: Array.from({ length: options?.refs || 0 }, (_, index) => ({ type: 'asset' as const, id: index ? 'asset_other_' + index : 'asset_canvas' })) } } }
  const uploads: string[] = []
  const savedTasks: string[] = []
  const paid: string[] = []
  let failUpload = !!options?.failUpload
  let assets = options?.task ? [] : [originalAsset]
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/client/images/tasks') paid.push(request.url()) })
  await page.route('**/api/v1/client/projects/prj_1/canvas', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: document })
    const body = route.request().postDataJSON()
    expect(body.expectedRevision).toBe(document.revision)
    document = { ...body, projectId: 'prj_1', revision: document.revision + 1 }
    return route.fulfill({ json: document })
  })
  await page.route('**/api/v1/client/images/catalog', route => route.fulfill({ json: { available: true, pricingRevision: 'p1', maxCount: 1, maxReferences: 4, models: [{ id: 'image_flare', name: 'GPT Image 2.6 Flare', sizes: ['1024x1024'], qualities: ['low'], supportsReference: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: .05 }] }] } }))
  await page.route('**/api/v1/client/projects/prj_1/assets*', route => route.fulfill({ json: { items: assets } }))
  await page.route('**/api/v1/client/assets/*', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/images/tasks/tsk_image_fixture', route => route.fulfill({ json: finished }))
  await page.route('**/api/v1/client/images/tasks/tsk_image_fixture/result*', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/projects/prj_1/uploads?*', route => {
    uploads.push(route.request().url())
    if (failUpload) { failUpload = false; return route.fulfill({ status: 400, json: { message: '本次上传失败，请重试' } }) }
    const item: AssetFile = { ...originalAsset, id: 'asset_uploaded', name: '参考图片.png', url: '/api/v1/client/projects/prj_1/files/asset_uploaded' }
    assets = [...assets, item]
    return route.fulfill({ json: { item, path: ['资产', '素材'] } })
  })
  await page.route('**/api/v1/client/tasks/tsk_image_fixture/save-to-project', route => {
    savedTasks.push(route.request().url())
    const asset = { ...originalAsset, id: 'asset_saved', name: '生成图片.png', sourceTask: finished.id, url: '/api/v1/client/assets/asset_saved' }
    assets = [asset]
    return route.fulfill({ json: { asset, path: ['资产', '素材'] } })
  })
  return { uploads, savedTasks, paid, getDocument: () => document }
}

async function openCanvas(page: Page) {
  await page.goto('/app/create/image?project=prj_1')
  await expect(page.getByRole('heading', { name: '图片画布', exact: true })).toBeVisible()
  const expand = page.getByRole('button', { name: '展开图片创作栏', exact: true })
  await expect(page.locator('.image-canvas-composer-heading')).toBeVisible()
  if (await expand.isVisible()) await expand.click()
}

async function selectReferenceUpload(page: Page) {
  await page.getByRole('button', { name: '添加参考图片', exact: true }).click()
  await page.getByRole('menuitem', { name: '上传参考图', exact: true }).click()
  await page.getByLabel('选择参考图片文件', { exact: true }).setInputFiles(imageFile)
  return page.getByRole('dialog', { name: '上传参考图片', exact: true })
}

test('image prompt edits inline and commits expanded dialog edits only on apply', async ({ page }) => {
  const fixture = await mockCompactCanvas(page)
  await openCanvas(page)
  const inline = page.getByLabel('图片描述', { exact: true })
  await expect(inline).toBeEditable()
  await expect(inline).toHaveAccessibleName('图片描述')
  const hiddenLabel = await page.locator('label[for="image-prompt"]').boundingBox()
  expect(hiddenLabel!.width).toBeLessThanOrEqual(1)
  expect(hiddenLabel!.height).toBeLessThanOrEqual(1)
  const heading = page.locator('.image-canvas-composer-heading')
  await expect(heading).not.toContainText('图片创作')
  const expand = page.getByRole('button', { name: '展开编辑图片描述', exact: true })
  const collapse = page.getByRole('button', { name: '收起图片创作栏', exact: true })
  const expandBox = await expand.boundingBox()
  const collapseBox = await collapse.boundingBox()
  expect(expandBox!.y).toBeCloseTo(collapseBox!.y, 1)
  expect(expandBox!.height).toBe(collapseBox!.height)
  expect(expandBox!.x + expandBox!.width).toBeLessThanOrEqual(collapseBox!.x)
  await inline.click()
  await expect(inline).toHaveCSS('border-top-width', '0px')
  await expect(inline).toHaveCSS('outline-style', 'none')
  await expect(page.getByRole('dialog', { name: '编辑图片描述', exact: true })).not.toBeVisible()
  await inline.fill('原位输入的图片描述')
  await expect(page.getByRole('dialog', { name: '编辑图片描述', exact: true })).not.toBeVisible()
  await expect.poll(() => fixture.getDocument().draft?.prompt).toBe('原位输入的图片描述')
  await page.screenshot({ path: test.info().outputPath('image-composer-expanded-review.png'), animations: 'disabled' })
  await expand.click()
  const expandedInput = page.getByRole('textbox', { name: '提示词内容', exact: true })
  await expect(expandedInput).toHaveCSS('resize', 'vertical')
  await expandedInput.fill('取消的图片描述')
  if (page.viewportSize()!.width >= 768) {
    const before = await expandedInput.boundingBox()
    await page.mouse.move(before!.x + before!.width - 5, before!.y + before!.height - 5)
    await page.mouse.down()
    await page.mouse.move(before!.x + before!.width - 5, before!.y + before!.height + 27, { steps: 3 })
    await page.mouse.up()
    await expect.poll(async () => (await expandedInput.boundingBox())!.height).toBeGreaterThan(before!.height + 8)
  }
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  expect(fixture.getDocument().draft?.prompt).toBe('原位输入的图片描述')
  await fillPrompt(page, '图片描述', '保留并应用的图片描述')
  await expect.poll(() => fixture.getDocument().draft?.prompt).toBe('保留并应用的图片描述')
  expect(fixture.paid).toEqual([])
})

test('a 320 wide image version context keeps its label and both header actions reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const fixture = await mockCompactCanvas(page, { task: true })
  await openCanvas(page)
  await page.getByRole('button', { name: '查看来源与版本 生成图片', exact: true }).click()
  await page.getByRole('dialog', { name: '来源与版本', exact: true }).getByRole('button', { name: '再生成一个版本', exact: true }).click()
  const heading = page.locator('.image-canvas-composer-heading')
  await expect(heading).toContainText('创建图片新版本')
  const independent = heading.getByRole('button', { name: '独立创作', exact: true })
  const expand = heading.getByRole('button', { name: '展开编辑图片描述', exact: true })
  const collapse = heading.getByRole('button', { name: '收起图片创作栏', exact: true })
  for (const action of [independent, expand, collapse]) await expect(action).toBeInViewport({ ratio: 1 })
  const expandBox = await expand.boundingBox()
  const collapseBox = await collapse.boundingBox()
  expect(expandBox!.height).toBeGreaterThanOrEqual(44)
  expect(collapseBox!.height).toBeGreaterThanOrEqual(44)
  expect(expandBox!.y).toBeCloseTo(collapseBox!.y, 1)
  expect(expandBox!.x + expandBox!.width).toBeLessThanOrEqual(collapseBox!.x)
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth)).toBe(0)
  await page.screenshot({ path: test.info().outputPath('image-composer-version-320-review.png'), animations: 'disabled' })
  expect(fixture.paid).toEqual([])
})

test('a local reference is uploaded only on confirmation and never becomes a canvas node', async ({ page }) => {
  const fixture = await mockCompactCanvas(page)
  await openCanvas(page)
  const cancelled = await selectReferenceUpload(page)
  await expect(cancelled.getByRole('img', { name: imageFile.name, exact: true })).toBeVisible()
  expect(fixture.uploads).toEqual([])
  await cancelled.getByRole('button', { name: '取消', exact: true }).click()
  expect(fixture.uploads).toEqual([])
  const confirmed = await selectReferenceUpload(page)
  await confirmed.getByRole('button', { name: '上传并用作参考', exact: true }).click()
  await expect(confirmed).not.toBeVisible()
  await expect.poll(() => fixture.getDocument().draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: 'asset_uploaded' }])
  expect(fixture.uploads).toHaveLength(1)
  expect(fixture.getDocument().nodes).toHaveLength(1)
  await expect(page.getByRole('img', { name: '参考图片 1', exact: true })).toBeVisible()
  await page.reload()
  const expand = page.getByRole('button', { name: '展开图片创作栏', exact: true })
  await expect(page.locator('.image-canvas-composer-heading')).toBeVisible()
  if (await expand.isVisible()) await expand.click()
  await expect(page.getByRole('img', { name: '参考图片 1', exact: true })).toBeVisible()
  expect(fixture.paid).toEqual([])
})

test('image references have the same colors in inline and expanded prompt editing', async ({ page }) => {
  const fixture = await mockCompactCanvas(page, { refs: 1 })
  await openCanvas(page)
  const inline = page.getByLabel('图片描述', { exact: true })
  await inline.fill('以@图片1为主体，移除@已移除图片2')
  const mirror = page.locator('.prompt-textarea-mirror').first()
  await expect(mirror.locator('[data-reference-state="reference"]')).toHaveText('@图片1')
  await expect(mirror.locator('[data-reference-state="invalid"]')).toHaveText('@已移除图片2')
  await page.getByRole('button', { name: '展开编辑图片描述', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑图片描述', exact: true })
  await expect(editor.locator('[data-reference-state="reference"]')).toHaveText('@图片1')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect.poll(() => fixture.getDocument().draft?.prompt).toBe('以@图片1为主体，移除@已移除图片2')
  expect(fixture.paid).toEqual([])
})

test('canvas uploads remain a separate explicit action and do not become generation references', async ({ page }) => {
  const fixture = await mockCompactCanvas(page)
  await openCanvas(page)
  if (page.viewportSize()!.width < 768) await page.getByRole('button', { name: '收起图片创作栏', exact: true }).click()
  await page.getByRole('button', { name: '上传图片到画布', exact: true }).click()
  await page.getByLabel('选择画布图片文件', { exact: true }).setInputFiles(imageFile)
  const dialog = page.getByRole('dialog', { name: '上传图片到画布', exact: true })
  expect(fixture.uploads).toEqual([])
  await dialog.getByRole('button', { name: '上传并添加', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes.length).toBe(2)
  expect(fixture.getDocument().draft?.sourceMeta?.refs).toEqual([])
  expect(fixture.uploads).toHaveLength(1)
  expect(fixture.paid).toEqual([])
})

test('failed reference uploads keep the file and old references for a safe retry', async ({ page }) => {
  const fixture = await mockCompactCanvas(page, { failUpload: true, refs: 1 })
  await openCanvas(page)
  const dialog = await selectReferenceUpload(page)
  await dialog.getByRole('button', { name: '上传并用作参考', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('本次上传失败，请重试')
  await expect(dialog.getByRole('img', { name: imageFile.name, exact: true })).toBeVisible()
  expect(fixture.getDocument().draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: 'asset_canvas' }])
  await dialog.getByRole('button', { name: '上传并用作参考', exact: true }).click()
  await expect.poll(() => fixture.getDocument().draft?.sourceMeta?.refs?.length).toBe(2)
  expect(fixture.getDocument().nodes).toHaveLength(1)
  expect(fixture.paid).toEqual([])
})

test('reference imports require confirmation without adding another canvas node', async ({ page }) => {
  const fixture = await mockCompactCanvas(page)
  await page.goto('/app/create/image?project=prj_1&fromAsset=asset_canvas&assetAction=reference')
  const dialog = page.getByRole('dialog', { name: '将资产用作参考图片', exact: true })
  await expect(dialog.getByRole('img', { name: originalAsset.name, exact: true })).toBeVisible()
  expect(fixture.getDocument().draft?.sourceMeta?.refs).toEqual([])
  await dialog.getByRole('button', { name: '确认用作参考', exact: true }).click()
  await expect.poll(() => fixture.getDocument().draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: originalAsset.id }])
  expect(fixture.getDocument().nodes).toHaveLength(1)
  await expect(page).not.toHaveURL(/fromAsset=/)
  expect(fixture.paid).toEqual([])
})

test('the four-image reference limit also applies to uploads and the small asset panel', async ({ page }) => {
  const fixture = await mockCompactCanvas(page, { refs: 4 })
  await openCanvas(page)
  await expect(page.getByRole('button', { name: '添加参考图片', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '项目资产', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '项目资产展示', exact: true })
  await expect(panel.getByRole('button', { name: '用作参考 画布图片.png', exact: true })).toBeDisabled()
  expect(fixture.getDocument().draft?.sourceMeta?.refs).toHaveLength(4)
  expect(fixture.uploads).toEqual([])
  expect(fixture.paid).toEqual([])
})

test('project assets open in a small panel and can become references without duplicating canvas content', async ({ page }) => {
  const fixture = await mockCompactCanvas(page)
  await openCanvas(page)
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
  await page.getByRole('button', { name: '查看此图片资产 画布图片', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '项目资产展示', exact: true })
  await expect(panel.getByRole('img', { name: '画布图片.png', exact: true })).toBeVisible()
  expect(await page.getByRole('dialog').count()).toBe(0)
  const box = await panel.boundingBox()
  expect(box!.width).toBeLessThanOrEqual(320)
  await panel.getByRole('button', { name: '用作参考 画布图片.png', exact: true }).click()
  await expect(panel).not.toBeVisible()
  await expect.poll(() => fixture.getDocument().draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: 'asset_canvas' }])
  expect(fixture.getDocument().nodes).toHaveLength(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width)
  expect(fixture.paid).toEqual([])
})

test('a completed image exposes save and download controls before it is selected', async ({ page }) => {
  const fixture = await mockCompactCanvas(page, { task: true })
  await openCanvas(page)
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
  const save = page.getByRole('button', { name: '保存此图片到资产 生成图片', exact: true })
  await expect(save).toBeVisible()
  const download = page.getByRole('button', { name: '下载此图片 生成图片', exact: true })
  await expect(download).toBeVisible()
  const [downloaded] = await Promise.all([page.waitForEvent('download'), download.click()])
  expect(downloaded.suggestedFilename()).toContain('生成图片')
  await save.click()
  let dialog = page.getByRole('dialog', { name: '保存图片到资产', exact: true })
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(fixture.savedTasks).toEqual([])
  await save.click()
  dialog = page.getByRole('dialog', { name: '保存图片到资产', exact: true })
  await dialog.getByRole('button', { name: '确认保存', exact: true }).click()
  await expect.poll(() => fixture.getDocument().nodes[0]?.assetId).toBe('asset_saved')
  await expect(page.getByRole('complementary', { name: '项目资产展示', exact: true }).getByRole('img', { name: '生成图片.png', exact: true })).toBeVisible()
  expect(fixture.savedTasks).toHaveLength(1)
  expect(fixture.paid).toEqual([])
})

test('reference removal keeps prompt mentions aligned and prevents a removed image from being submitted', async ({ page }) => {
  const fixture = await mockCompactCanvas(page, { refs: 2 })
  await openCanvas(page)
  await fillPrompt(page, '图片描述', '参考@图片2的构图')
  await page.getByRole('button', { name: '移除参考图片 1', exact: true }).click()
  await expect.poll(() => fixture.getDocument().draft?.prompt).toBe('参考@图片1的构图')
  await expect.poll(() => fixture.getDocument().draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: 'asset_other_1' }])
  await page.getByRole('button', { name: '移除参考图片 1', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('图片已移除')
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  expect(fixture.paid).toEqual([])
})

for (const referenceCount of [1, 4]) {
  test(`a 320 by 568 image canvas keeps actions visible and all ${referenceCount} references keyboard reachable`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    const fixture = await mockCompactCanvas(page, { refs: referenceCount })
    await openCanvas(page)
    const inputRegion = page.getByRole('region', { name: '图片创作输入', exact: true })
    const collapse = page.getByRole('button', { name: '收起图片创作栏', exact: true })
    const generate = page.getByRole('button', { name: '生成图片', exact: true })
    await expect(inputRegion).toBeVisible()
    await expect(collapse).toBeInViewport({ ratio: 1 })
    await expect(generate).toBeInViewport({ ratio: 1 })
    const initialActions = await page.locator('.image-canvas-composer-actions').boundingBox()
    const initialHeading = await page.locator('.image-canvas-composer-heading').boundingBox()
    expect((await page.locator('.image-canvas-stage').boundingBox())!.height).toBeGreaterThanOrEqual(80)

    await inputRegion.focus()
    await page.keyboard.press('Control+End')
    await expect.poll(() => inputRegion.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
    await expect(inputRegion.getByRole('button', { name: '1024 × 1024 · 低', exact: true })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Control+Home')
    await expect.poll(() => inputRegion.evaluate(element => element.scrollTop)).toBe(0)
    const expandEditor = page.getByRole('button', { name: '展开编辑图片描述', exact: true })
    await expect(expandEditor).toBeInViewport({ ratio: 1 })
    expect((await expandEditor.boundingBox())!.y).toBeCloseTo((await collapse.boundingBox())!.y, 1)
    await page.keyboard.press('Tab')
    const preview = page.getByLabel('图片描述', { exact: true })
    await expect(preview).toBeFocused()
    await expect(preview).toBeInViewport({ ratio: .25 })
    for (let at = 0; at < referenceCount; at++) await page.keyboard.press('Tab')
    const lastRemove = inputRegion.getByRole('button', { name: `移除参考图片 ${referenceCount}`, exact: true })
    await expect(lastRemove).toBeFocused()
    await expect(lastRemove).toBeInViewport({ ratio: 1 })
    await expect(inputRegion.getByRole('img', { name: `参考图片 ${referenceCount}`, exact: true })).toBeInViewport({ ratio: .5 })
    await expect(collapse).toBeInViewport({ ratio: 1 })
    await expect(generate).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.image-canvas-composer-actions').boundingBox()).toEqual(initialActions)
    expect(await page.locator('.image-canvas-composer-heading').boundingBox()).toEqual(initialHeading)
    expect(await page.locator('.workspace-scroll').evaluate(element => element.scrollTop)).toBe(0)
    const overflow = await page.evaluate(() => ({
      x: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      y: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - innerHeight,
    }))
    expect(overflow).toEqual({ x: 0, y: 0 })
    await expect(page.getByRole('button', { name: '选择工具', exact: true })).not.toBeVisible()
    await collapse.click()
    await expect(page.getByRole('button', { name: '选择工具', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: '上传图片到画布', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: '添加文本', exact: true })).toBeInViewport({ ratio: 1 })
    expect(fixture.uploads).toEqual([])
    expect(fixture.paid).toEqual([])
  })
}

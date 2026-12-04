import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type { AssetFile } from '../src/features/library/types'
import type { CanvasDocument, CanvasItem } from '../src/features/image-canvas/types'
import type { TaskItem } from '../src/features/tasks/types'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const asset = (id: string, name: string, folderPath: string[], type: AssetFile['type'] = 'image'): AssetFile => ({
  id, name, type, folderPath, size: '1 KB', time: '11-16 10:00', url: `/api/v1/client/assets/${id}`,
})
const directoryFiles = [
  asset('root', '项目封面.png', []),
  asset('person', '人物正面.png', ['资产', '人物']),
  asset('side', '人物侧面.webp', ['资产', '人物', '主角', '侧面']),
  asset('motion', '人物动作.mp4', ['资产', '人物'], 'video'),
  asset('backup', '人物备份.png', ['资产', '人物备份']),
  asset('custom', '分镜人物.png', ['分镜稿', '人物']),
  asset('audio', '人物旁白.mp3', ['资产', '人物'], 'audio'),
  asset('music', '只有声音.wav', ['仅音频目录'], 'audio'),
]
const foreignFiles = [asset('foreign', '另一项目的灯笼.png', ['创作参考', '灯笼'])]
const manyFiles = (count: number) => Array.from({ length: count }, (_, index) => asset(
  `portrait_${index + 1}`, `成年主角黄黑骑手服人物设定参考图_${String(index + 1).padStart(2, '0')}_正面和衣服细节.png`, ['资产', '人物'],
))
const placedSide: CanvasItem = {
  id: 'node_side', type: 'image', x: 96, y: 48, width: 256, height: 312,
  assetId: 'side', assetProjectId: 'prj_a', text: '画布已放人物',
}

async function setup(page: Page, options: { files?: AssetFile[]; nodes?: CanvasItem[] } = {}) {
  await mockApi(page)
  const documentFor = (projectId: string, nodes: CanvasItem[]): CanvasDocument => ({
    projectId, revision: 0, nodes, viewport: { x: 0, y: 0, zoom: 1 },
    draft: { prompt: '保留现有构图、人物和对白。', modelId: 'image_flare', size: '1024x1024', quality: 'low', sourceMeta: { refs: [] } },
  })
  const state = {
    assets: new Map<string, AssetFile[]>([['prj_a', options.files || directoryFiles], ['prj_b', foreignFiles]]),
    documents: new Map<string, CanvasDocument>([['prj_a', documentFor('prj_a', options.nodes || [])], ['prj_b', documentFor('prj_b', [])]]),
    saves: [] as CanvasDocument[],
    assetReads: [] as string[],
    mediaReads: [] as Array<{ id: string; authorization: string | null }>,
    taskReads: [] as Array<{ projectId: string; page: number }>,
    unexpectedWrites: [] as string[],
    assetGates: new Map<string, Promise<void>>(),
  }
  await page.route('**/api/v1/client/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const canvas = path.match(/^\/client\/projects\/([^/]+)\/canvas$/)
    if (canvas) {
      const projectId = decodeURIComponent(canvas[1])
      const current = state.documents.get(projectId)!
      if (request.method() === 'GET') return route.fulfill({ json: current })
      expect(request.method()).toBe('PUT')
      const value = request.postDataJSON() as CanvasDocument & { expectedRevision: number }
      expect(value.expectedRevision).toBe(current.revision)
      const next = { projectId, revision: current.revision + 1, nodes: value.nodes, viewport: value.viewport, draft: value.draft }
      state.documents.set(projectId, next)
      state.saves.push(structuredClone(next))
      return route.fulfill({ json: next })
    }
    if (!['GET', 'HEAD'].includes(request.method())) {
      state.unexpectedWrites.push(`${request.method()} ${path}`)
      return route.fulfill({ status: 400, json: { message: '资产浏览验收不允许上传、估价或生成任务' } })
    }
    if (path === '/client/projects') return route.fulfill({ json: {
      currentProjectId: 'prj_a', items: [
        { id: 'prj_a', name: '人物短片', desc: '', createdAt: '2026-11-16', trashed: false, isDefault: true, fileCount: state.assets.get('prj_a')!.length },
        { id: 'prj_b', name: '灯笼短片', desc: '', createdAt: '2026-11-16', trashed: false, fileCount: foreignFiles.length },
      ],
    } })
    const listing = path.match(/^\/client\/projects\/([^/]+)\/assets$/)
    if (listing) {
      const projectId = decodeURIComponent(listing[1])
      state.assetReads.push(projectId)
      const items = structuredClone(state.assets.get(projectId) || [])
      if (state.assetGates.has(projectId)) await state.assetGates.get(projectId)
      return route.fulfill({ json: { items } })
    }
    const media = path.match(/^\/client\/assets\/([^/]+)$/)
    if (media) {
      const id = decodeURIComponent(media[1])
      state.mediaReads.push({ id, authorization: await request.headerValue('authorization') })
      return route.fulfill({ body: png, contentType: id === 'motion' ? 'video/mp4' : 'image/png' })
    }
    if (path === '/client/images/catalog') return route.fulfill({ json: {
      available: true, pricingRevision: 'test-p1', maxCount: 1, maxReferences: 4,
      models: [{ id: 'image_flare', name: 'GPT Image 2.6 Flare', sizes: ['1024x1024'], qualities: ['low'], supportsReference: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: .05 }] }],
    } })
    if (path === '/client/tasks') {
      const projectId = url.searchParams.get('projectId') || ''
      const current = Number(url.searchParams.get('page') || 1)
      state.taskReads.push({ projectId, page: current })
      const records: TaskItem[] = Array.from({ length: 13 }, (_, index) => ({
        id: `history_${index + 1}`, projectId, kind: index % 2 ? 'video' : 'image',
        title: `${projectId === 'prj_b' ? '灯笼' : '人物'}生成记录 ${String(index + 1).padStart(2, '0')}`,
        mode: '多图生成视频', status: '已完成', progress: 100, duration: '5 秒', resolution: '768P', cost: .05,
        time: '11-16 10:00', thumbUrl: '', savedToProject: index === 0,
      }))
      return route.fulfill({ json: { items: records.slice((current - 1) * 12, current * 12), total: 13, page: current, pageSize: 12, counts: { 全部: 13, 已完成: 13 } } })
    }
    return route.fallback()
  })
  return state
}

type State = Awaited<ReturnType<typeof setup>>
const panelOf = (page: Page) => page.getByRole('complementary', { name: '项目资产展示', exact: true })
const browserOf = (panel: Locator) => panel.getByRole('region', { name: '项目资产浏览内容', exact: true })
const navigationOf = (panel: Locator) => panel.getByRole('navigation', { name: '项目资产目录路径', exact: true })
const previewOf = (panel: Locator, name: string) => panel.getByRole('button', { name: `预览资产 ${name}`, exact: true })
const folderOf = (panel: Locator, name: string) => browserOf(panel).getByRole('button', { name: `进入文件夹 ${name}`, exact: true })

async function openCanvas(page: Page) {
  await page.goto('/app/create/image?project=prj_a')
  await expect(page.getByRole('heading', { name: '图片画布', exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '画布项目', exact: true })).toContainText('人物短片')
  await expect(page.locator('.image-canvas-composer-heading')).toBeVisible()
}

async function openPanel(page: Page) {
  await page.getByRole('button', { name: '项目资产', exact: true }).click()
  const panel = panelOf(page)
  await expect(browserOf(panel)).toBeVisible()
  return panel
}

async function enter(panel: Locator, ...segments: string[]) {
  for (const segment of segments) await folderOf(panel, segment).click()
}

async function root(panel: Locator) {
  const control = navigationOf(panel).getByRole('button', { name: '项目根目录', exact: true })
  await control.click()
  await expect(control).toHaveAttribute('aria-current', 'page')
}

async function noPageOverflow(page: Page) {
  expect(await page.evaluate(() => ({
    x: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
    y: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - innerHeight,
  }))).toEqual({ x: 0, y: 0 })
}

async function assertScrollableCards(panel: Locator, files: AssetFile[]) {
  const browser = browserOf(panel)
  await expect(browser.getByRole('button', { name: /^预览资产 / })).toHaveCount(files.length)
  const first = previewOf(panel, files[0].name)
  const last = previewOf(panel, files.at(-1)!.name)
  expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(96)
  const geometry = await browser.evaluate(element => ({ height: element.clientHeight, content: element.scrollHeight, overflow: getComputedStyle(element).overflowY }))
  expect(geometry.height).toBeGreaterThan(0)
  expect(geometry.content).toBeGreaterThan(geometry.height)
  expect(['auto', 'scroll']).toContain(geometry.overflow)
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
  expect((await last.boundingBox())!.height).toBeGreaterThanOrEqual(96)
  const lastAdd = panel.getByRole('button', { name: `添加到画布 ${files.at(-1)!.name}`, exact: true })
  await lastAdd.scrollIntoViewIfNeeded()
  await expect(lastAdd).toBeInViewport({ ratio: 1 })
  await expect(panel.getByRole('button', { name: `用作参考 ${files.at(-1)!.name}`, exact: true })).toBeInViewport({ ratio: 1 })
  expect(await browser.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await browser.evaluate(element => { element.scrollTop = 0 })
  await expect(first).toBeInViewport({ ratio: 1 })
}

function content(state: State, projectId = 'prj_a') {
  const value = state.documents.get(projectId)!
  return structuredClone({ nodes: value.nodes, draft: value.draft })
}

test('visual project asset browser keeps 29 thumbnails and readable names inside its own scrolling panel', async ({ page }) => {
  const files = manyFiles(29)
  const state = await setup(page, { files })
  await openCanvas(page)
  const panel = await openPanel(page)
  await expect(navigationOf(panel).getByRole('button', { name: '人物', exact: true })).toHaveAttribute('aria-current', 'page')
  await assertScrollableCards(panel, files)
  const name = browserOf(panel).getByText(files[0].name, { exact: true })
  await expect(name).toBeInViewport({ ratio: 1 })
  const typography = await name.evaluate(element => ({ height: element.getBoundingClientRect().height, line: Number.parseFloat(getComputedStyle(element).lineHeight) }))
  expect(typography.height).toBeGreaterThanOrEqual(typography.line * 2 - 1)
  await expect(panel.getByRole('button', { name: '收起项目资产', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(panel.getByRole('button', { name: '管理资产', exact: true })).toBeInViewport({ ratio: 1 })
  await noPageOverflow(page)
  await page.evaluate(() => document.fonts.ready)
  await expect(panel.getByRole('img')).toHaveCount(29)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('canvas-project-assets-review.png'), animations: 'disabled' })
  await expect(page).toHaveScreenshot('canvas-project-assets.png', { animations: 'disabled' })
  expect(content(state).nodes).toEqual([])
  expect(state.unexpectedWrites).toEqual([])
})

test('a 320 by 568 canvas keeps 36 asset cards readable and the last explicit action reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const files = manyFiles(36)
  const state = await setup(page, { files })
  await openCanvas(page)
  const panel = await openPanel(page)
  await page.screenshot({ path: test.info().outputPath('short-assets-review.png'), animations: 'disabled' })
  await assertScrollableCards(panel, files)
  await expect(panel.getByRole('button', { name: '收起项目资产', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(panel.getByRole('button', { name: '其他项目', exact: true })).toBeInViewport({ ratio: 1 })
  await noPageOverflow(page)
  expect(state.unexpectedWrites).toEqual([])
})

test('project folders use precise segments and count eligible images and videos without audio-only folders', async ({ page }) => {
  const state = await setup(page)
  await openCanvas(page)
  const panel = await openPanel(page)
  await expect(navigationOf(panel).getByRole('button', { name: '项目根目录', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(previewOf(panel, '项目封面.png')).toBeVisible()
  await expect(folderOf(panel, '资产')).toContainText('4 项')
  await expect(folderOf(panel, '分镜稿')).toContainText('1 项')
  await expect(folderOf(panel, '仅音频目录')).toHaveCount(0)
  await enter(panel, '资产')
  await expect(folderOf(panel, '人物')).toContainText('3 项')
  await expect(folderOf(panel, '人物备份')).toContainText('1 项')
  await enter(panel, '人物')
  await expect(previewOf(panel, '人物正面.png')).toBeVisible()
  await expect(previewOf(panel, '人物动作.mp4')).toBeVisible()
  await expect(previewOf(panel, '人物备份.png')).toHaveCount(0)
  await expect(previewOf(panel, '人物旁白.mp3')).toHaveCount(0)
  await expect(folderOf(panel, '主角')).toContainText('1 项')
  await enter(panel, '主角', '侧面')
  await expect(previewOf(panel, '人物侧面.webp')).toBeVisible()
  await expect(navigationOf(panel).getByRole('button', { name: '侧面', exact: true })).toHaveAttribute('aria-current', 'page')
  await navigationOf(panel).getByRole('button', { name: '资产', exact: true }).click()
  await enter(panel, '人物备份')
  await expect(previewOf(panel, '人物备份.png')).toBeVisible()
  await expect(previewOf(panel, '人物正面.png')).toHaveCount(0)
  await root(panel)
  await enter(panel, '分镜稿', '人物')
  await expect(previewOf(panel, '分镜人物.png')).toBeVisible()
  expect(state.assetReads).toEqual(['prj_a'])
  expect(state.unexpectedWrites).toEqual([])
})

test('the initial common directory includes video assets and excludes audio locations', async ({ page }) => {
  const state = await setup(page, { files: [
    asset('portrait', '人物设定.png', ['资产', '人物', '设定']),
    asset('motion', '人物动作.mp4', ['资产', '人物'], 'video'),
    asset('audio', '旁白.mp3', [], 'audio'),
  ] })
  await openCanvas(page)
  const panel = await openPanel(page)
  await expect(navigationOf(panel).getByRole('button', { name: '人物', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(previewOf(panel, '人物动作.mp4')).toBeVisible()
  await expect(folderOf(panel, '设定')).toContainText('1 项')
  await expect(previewOf(panel, '旁白.mp3')).toHaveCount(0)
  await root(panel)
  await expect(folderOf(panel, '资产')).toContainText('2 项')
  expect(state.unexpectedWrites).toEqual([])
})

test('image preview uses the authenticated original asset and cancellation or Escape preserves nodes and draft', async ({ page }) => {
  const file = { ...asset('original', '旧任务已删除的人物原图.png', ['资产', '人物']), sourceTask: 'deleted_source_task' }
  const state = await setup(page, { files: [file], nodes: [placedSide] })
  await openCanvas(page)
  const panel = await openPanel(page)
  const before = content(state)
  const thumbnail = previewOf(panel, file.name)
  const dialog = page.getByRole('dialog', { name: '资产预览', exact: true })
  for (const close of ['cancel', 'escape'] as const) {
    const readsBefore = state.mediaReads.filter(item => item.id === file.id).length
    await thumbnail.click()
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(file.name)
    await expect(dialog).toContainText('资产 / 人物')
    const image = dialog.getByRole('img', { name: file.name, exact: true })
    await expect(image).toBeVisible()
    await expect(image).toHaveCSS('object-fit', 'contain')
    await expect.poll(() => state.mediaReads.filter(item => item.id === file.id).length).toBeGreaterThan(readsBefore)
    expect(state.mediaReads.filter(item => item.id === file.id).every(item => item.authorization === 'Bearer fixture-access')).toBe(true)
    if (close === 'cancel') await dialog.getByRole('button', { name: '关闭预览', exact: true }).click()
    else await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
    await expect(thumbnail).toBeFocused()
    expect(content(state)).toEqual(before)
    await expect(page.locator('.react-flow__node')).toHaveCount(1)
  }
  expect(state.unexpectedWrites).toEqual([])
})

test('saved videos preview with native controls and never expose an image reference action', async ({ page }) => {
  const file = asset('motion', '人物动作.mp4', ['资产', '人物'], 'video')
  const state = await setup(page, { files: [file] })
  await openCanvas(page)
  const panel = await openPanel(page)
  const before = content(state)
  await expect(panel.getByRole('button', { name: `用作参考 ${file.name}`, exact: true })).toHaveCount(0)
  await previewOf(panel, file.name).click()
  const dialog = page.getByRole('dialog', { name: '资产预览', exact: true })
  await expect(dialog.locator('video')).toHaveAttribute('controls', '')
  await expect(dialog.locator('video')).toHaveAttribute('src', /^blob:/)
  await expect(dialog.getByRole('img')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(previewOf(panel, file.name)).toBeFocused()
  expect(content(state)).toEqual(before)
  expect(state.unexpectedWrites).toEqual([])
})

test('explicit add, locate, duplicate and reference actions keep the asset panel open', async ({ page }) => {
  const file = asset('portrait', '人物设定.png', ['资产', '人物'])
  const state = await setup(page, { files: [file] })
  await openCanvas(page)
  const panel = await openPanel(page)
  await previewOf(panel, file.name).click()
  await page.getByRole('dialog', { name: '资产预览', exact: true }).getByRole('button', { name: '关闭预览', exact: true }).click()
  expect(content(state).nodes).toEqual([])
  await panel.getByRole('button', { name: `添加到画布 ${file.name}`, exact: true }).click()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).nodes.length).toBe(1)
  const first = content(state).nodes[0]
  expect(first).toMatchObject({ assetId: file.id, assetProjectId: 'prj_a', type: 'image' })
  await panel.getByRole('button', { name: `定位画布 ${file.name}`, exact: true }).click()
  await expect(panel).toBeVisible()
  await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', first.id)
  expect(content(state).nodes).toHaveLength(1)
  await panel.getByRole('button', { name: `再放一份 ${file.name}`, exact: true }).click()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).nodes.length).toBe(2)
  const copies = content(state).nodes
  expect(copies.every(item => item.assetId === file.id && item.assetProjectId === 'prj_a')).toBe(true)
  expect(new Set(copies.map(item => item.id)).size).toBe(2)
  await panel.getByRole('button', { name: `用作参考 ${file.name}`, exact: true }).click()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: file.id }])
  expect(content(state).nodes).toEqual(copies)
  expect(state.unexpectedWrites).toEqual([])
})

test('consecutive additions keep the current nested folder and its scroll position', async ({ page }) => {
  const files = manyFiles(36)
  const state = await setup(page, { files: [asset('cover', '项目封面.png', []), ...files] })
  await openCanvas(page)
  const panel = await openPanel(page)
  await enter(panel, '资产', '人物')
  const browser = browserOf(panel)
  const originalBrowser = await browser.elementHandle()
  const first = files.at(-2)!
  const second = files.at(-1)!
  const addFirst = panel.getByRole('button', { name: `添加到画布 ${first.name}`, exact: true })
  await addFirst.scrollIntoViewIfNeeded()
  const scrollBefore = await browser.evaluate(element => element.scrollTop)
  expect(scrollBefore).toBeGreaterThan(0)
  await addFirst.click()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).nodes.map(node => node.assetId)).toEqual([first.id])
  await expect(navigationOf(panel).getByRole('button', { name: '人物', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(await originalBrowser!.evaluate(element => element.isConnected)).toBe(true)
  expect(await browser.evaluate(element => element.scrollTop)).toBeGreaterThan(scrollBefore * .8)
  await panel.getByRole('button', { name: `添加到画布 ${second.name}`, exact: true }).click()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).nodes.map(node => node.assetId)).toEqual([first.id, second.id])
  await expect(navigationOf(panel).getByRole('button', { name: '人物', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(await originalBrowser!.evaluate(element => element.isConnected)).toBe(true)
  expect(await browser.evaluate(element => element.scrollTop)).toBeGreaterThan(scrollBefore * .8)
  expect(state.unexpectedWrites).toEqual([])
})

test('preview add and reference actions close only the preview and preserve the asset browser', async ({ page }) => {
  const first = asset('front', '人物正面.png', ['资产', '人物'])
  const second = asset('side', '人物侧面.png', ['资产', '人物'])
  const state = await setup(page, { files: [first, second] })
  await openCanvas(page)
  const panel = await openPanel(page)
  const dialog = page.getByRole('dialog', { name: '资产预览', exact: true })
  await previewOf(panel, first.name).click()
  await dialog.getByRole('button', { name: '添加到画布', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).nodes.map(node => node.assetId)).toEqual([first.id])
  await previewOf(panel, second.name).click()
  await dialog.getByRole('button', { name: '用作参考', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: second.id }])
  expect(content(state).nodes.map(node => node.assetId)).toEqual([first.id])
  await expect(navigationOf(panel).getByRole('button', { name: '人物', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(state.unexpectedWrites).toEqual([])
})

test('continuous reference selection deduplicates images and respects the four reference limit', async ({ page }) => {
  const files = manyFiles(5)
  const state = await setup(page, { files })
  await openCanvas(page)
  const panel = await openPanel(page)
  const reference = (file: AssetFile) => panel.getByRole('button', { name: `用作参考 ${file.name}`, exact: true })
  await reference(files[0]).click()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: files[0].id }])
  await reference(files[0]).click()
  expect(content(state).draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: files[0].id }])
  for (const file of files.slice(1, 4)) {
    await reference(file).click()
    await expect(panel).toBeVisible()
  }
  const expected = files.slice(0, 4).map(file => ({ type: 'asset', id: file.id }))
  await expect.poll(() => content(state).draft?.sourceMeta?.refs).toEqual(expected)
  for (const file of files) await expect(reference(file)).toBeDisabled()
  await previewOf(panel, files[4].name).click()
  const dialog = page.getByRole('dialog', { name: '资产预览', exact: true })
  await expect(dialog.getByRole('button', { name: '用作参考', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: '添加到画布', exact: true })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(panel).toBeVisible()
  expect(content(state).draft?.sourceMeta?.refs).toEqual(expected)
  expect(content(state).nodes).toEqual([])
  expect(state.unexpectedWrites).toEqual([])
})

test('placing and locating generation records keep the history tab and current page', async ({ page }) => {
  const state = await setup(page)
  await openCanvas(page)
  const panel = await openPanel(page)
  await panel.getByRole('button', { name: '生成记录', exact: true }).click()
  const next = panel.getByRole('button', { name: '下一页', exact: true })
  await next.scrollIntoViewIfNeeded()
  await next.click()
  const lastRecord = panel.locator('article').filter({ has: page.getByText('人物生成记录 13', { exact: true }) })
  await lastRecord.getByRole('button', { name: '放到画布', exact: true }).click()
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: '生成记录', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(next).toBeDisabled()
  await expect(panel.getByText('人物生成记录 01', { exact: true })).toHaveCount(0)
  await expect.poll(() => content(state).nodes.map(node => node.taskId)).toEqual(['history_13'])
  const firstNode = content(state).nodes[0]
  await lastRecord.getByRole('button', { name: '定位画布', exact: true }).click()
  await expect(panel).toBeVisible()
  await expect(next).toBeDisabled()
  expect(content(state).nodes).toEqual([firstNode])
  await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', firstNode.id)
  await panel.getByRole('button', { name: '上一页', exact: true }).click()
  const videoRecord = panel.locator('article').filter({ has: page.getByText('人物生成记录 02', { exact: true }) })
  await videoRecord.getByRole('button', { name: '放到画布', exact: true }).click()
  await expect(panel).toBeVisible()
  await expect.poll(() => content(state).nodes.map(node => ({ taskId: node.taskId, type: node.type }))).toEqual([
    { taskId: 'history_13', type: 'image' }, { taskId: 'history_2', type: 'video' },
  ])
  await expect(panel.getByRole('button', { name: '上一页', exact: true })).toBeDisabled()
  await expect(panel.getByRole('button', { name: '生成记录', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(state.unexpectedWrites).toEqual([])
})

test('explicit close controls still collapse the panel without removing selected assets or references', async ({ page }) => {
  const file = asset('portrait', '人物设定.png', ['资产', '人物'])
  const state = await setup(page, { files: [file] })
  await openCanvas(page)
  const panel = await openPanel(page)
  await panel.getByRole('button', { name: `添加到画布 ${file.name}`, exact: true }).click()
  await panel.getByRole('button', { name: `用作参考 ${file.name}`, exact: true }).click()
  await expect.poll(() => content(state).draft?.sourceMeta?.refs).toEqual([{ type: 'asset', id: file.id }])
  const before = content(state)
  const toggle = page.getByRole('button', { name: '项目资产', exact: true })
  await panel.getByRole('button', { name: '收起项目资产', exact: true }).click()
  await expect(panel).not.toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: `定位画布 ${file.name}`, exact: true })).toBeVisible()
  expect(content(state)).toEqual(before)
  await toggle.click()
  await expect(panel).not.toBeVisible()
  await toggle.click()
  await expect(panel).toBeVisible()
  expect(content(state)).toEqual(before)
  expect(state.unexpectedWrites).toEqual([])
})

test('revealing a placed asset opens its real nested directory rather than a similarly named folder', async ({ page }) => {
  const state = await setup(page, { nodes: [placedSide] })
  await openCanvas(page)
  await page.getByRole('button', { name: '查看此图片资产 画布已放人物', exact: true }).click()
  const panel = panelOf(page)
  await expect(navigationOf(panel).getByRole('button', { name: '侧面', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(previewOf(panel, '人物侧面.webp')).toBeVisible()
  await expect(previewOf(panel, '人物备份.png')).toHaveCount(0)
  await expect(browserOf(panel).locator('article[data-highlighted="true"]')).toContainText('人物侧面.webp')
  expect(content(state).nodes).toEqual([placedSide])
  expect(state.unexpectedWrites).toEqual([])
})

test('project changes clear prior directories and previews while project generation history remains paginated', async ({ page }) => {
  const state = await setup(page)
  await openCanvas(page)
  let panel = await openPanel(page)
  await enter(panel, '资产', '人物', '主角', '侧面')
  await previewOf(panel, '人物侧面.webp').click()
  await page.getByRole('dialog', { name: '资产预览', exact: true }).getByRole('button', { name: '关闭预览', exact: true }).click()
  await page.getByRole('combobox', { name: '画布项目', exact: true }).click()
  await page.getByRole('option', { name: '灯笼短片', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '画布项目', exact: true })).toContainText('灯笼短片')
  await expect(panelOf(page)).not.toBeVisible()
  let release!: () => void
  state.assetGates.set('prj_b', new Promise<void>(resolve => { release = resolve }))
  try {
    await page.getByRole('button', { name: '项目资产', exact: true }).click()
    panel = panelOf(page)
    await expect.poll(() => state.assetReads.includes('prj_b')).toBe(true)
    await expect(previewOf(panel, '人物侧面.webp')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: '资产预览', exact: true })).not.toBeVisible()
  } finally { release() }
  await expect(navigationOf(panel).getByRole('button', { name: '灯笼', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(previewOf(panel, '另一项目的灯笼.png')).toBeVisible()
  await expect(navigationOf(panel).getByRole('button', { name: '侧面', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: '生成记录', exact: true }).click()
  await expect(panel.getByText('灯笼生成记录 01', { exact: true })).toBeVisible()
  await expect(panel.getByText('灯笼生成记录 12', { exact: true })).toBeVisible()
  const next = panel.getByRole('button', { name: '下一页', exact: true })
  await next.scrollIntoViewIfNeeded()
  await next.click()
  await expect(panel.getByText('灯笼生成记录 13', { exact: true })).toBeVisible()
  await expect(panel.getByText('灯笼生成记录 01', { exact: true })).toHaveCount(0)
  await expect(next).toBeDisabled()
  await panel.getByRole('button', { name: '上一页', exact: true }).click()
  await expect(panel.getByText('灯笼生成记录 01', { exact: true })).toBeVisible()
  expect(state.taskReads).toContainEqual({ projectId: 'prj_b', page: 2 })
  expect(state.taskReads.every(item => item.projectId === 'prj_b')).toBe(true)
  await panel.getByRole('button', { name: '已存资产', exact: true }).click()
  await expect(previewOf(panel, '另一项目的灯笼.png')).toBeVisible()
  expect(state.unexpectedWrites).toEqual([])
})

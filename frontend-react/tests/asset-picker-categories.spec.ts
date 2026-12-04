import { expect, test, type Locator, type Page } from '@playwright/test'
import type { CanvasDocument } from '../src/features/image-canvas/types'
import { mockApi } from './fixtures'

type Asset = { id: string; name: string; type: string; folderPath: string[]; sourceTask?: string }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const initialAssets: Asset[] = [
  { id: 'person_root', name: '旅人正面.png', type: 'image', folderPath: ['资产', '人物'], sourceTask: 'tsk_source_person' },
  { id: 'person_close', name: '旅人近景.JPG', type: 'image', folderPath: ['资产', '人物', '主角'] },
  { id: 'person_side', name: '旅人侧面.webp', type: 'image', folderPath: ['资产', '人物', '主角', '侧面'] },
  { id: 'person_backup', name: '旅人备份.png', type: 'image', folderPath: ['资产', '人物备份'] },
  { id: 'scene', name: '雪原.webp', type: 'image', folderPath: ['资产', '场景', '外景'] },
  { id: 'prop', name: '旧怀表.jpg', type: 'image', folderPath: ['资产', '道具'] },
  { id: 'custom', name: '分镜草图.png', type: 'image', folderPath: ['资产', '分镜稿'] },
  { id: 'custom_person', name: '自定义旅人.png', type: 'image', folderPath: ['资产', '分镜稿', '人物'] },
  { id: 'material', name: '纸张纹理.png', type: 'image', folderPath: ['资产', '素材'] },
  { id: 'root', name: '项目封面.png', type: 'image', folderPath: [] },
  { id: 'gif', name: '转身.GIF', type: 'image', folderPath: ['资产', '人物'] },
  { id: 'svg', name: '轮廓.svg', type: 'image', folderPath: ['资产', '人物'] },
  { id: 'audio', name: '人物旁白.mp3', type: 'audio', folderPath: ['资产', '人物'] },
  { id: 'video', name: '人物动作.mp4', type: 'video', folderPath: ['资产', '人物'] },
  { id: 'tiff', name: '扫描稿.tiff', type: 'image', folderPath: ['资产', '分镜稿'] },
  { id: 'no_extension', name: '无后缀参考素材', type: 'image', folderPath: ['资产', '素材'] },
]

async function setup(page: Page) {
  await mockApi(page)
  const state = {
    assets: new Map<string, Asset[]>([
      ['prj_a', initialAssets],
      ['prj_b', [
        { id: 'foreign', name: '另一项目的灯笼.png', type: 'image', folderPath: ['创作参考', '道具'], sourceTask: 'tsk_source_foreign' },
        { id: 'foreign_cover', name: '灯笼封面.png', type: 'image', folderPath: [] },
      ]],
    ]),
    reads: [] as string[], delivered: [] as string[], paid: [] as string[], estimates: [] as Record<string, unknown>[],
    gates: new Map<string, Promise<void>>(), rejected: new Set<string>(),
    canvas: { projectId: 'prj_a', revision: 0, nodes: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { prompt: '一张测试用的参考图片', modelId: 'image_flare', size: '1024x1024', quality: 'low' } } as CanvasDocument,
  }
  await page.route('**/api/v1/client/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    if (request.method() === 'POST' && ['/client/tasks', '/client/images/tasks'].includes(path)) {
      state.paid.push(path)
      return route.fulfill({ status: 500, json: { message: '本测试不允许创建付费任务' } })
    }
    if (path === '/client/projects' && request.method() === 'GET') return route.fulfill({ json: {
      currentProjectId: 'prj_a', items: [
        { id: 'prj_a', name: '雪原短片', desc: '', createdAt: '2026-11-13', trashed: false, isDefault: true, fileCount: 16 },
        { id: 'prj_b', name: '灯笼短片', desc: '', createdAt: '2026-11-13', trashed: false, fileCount: 2 },
      ],
    } })
    const assets = path.match(/^\/client\/projects\/([^/]+)\/assets$/)
    if (assets) {
      const projectId = decodeURIComponent(assets[1])
      state.reads.push(projectId + url.search)
      const items = structuredClone(state.assets.get(projectId) || [])
      if (state.gates.has(projectId)) await state.gates.get(projectId)
      if (state.rejected.has(projectId)) return route.fulfill({ status: 503, json: { message: '这个项目的素材暂时无法读取' } })
      await route.fulfill({ json: { projectId, items } })
      state.delivered.push(projectId)
      return
    }
    if (/^\/client\/projects\/[^/]+\/files\//.test(path) || path.startsWith('/client/assets/')) return route.fulfill({ contentType: 'image/png', body: png })
    if (path === '/client/projects/prj_a/canvas') {
      if (request.method() === 'GET') return route.fulfill({ json: state.canvas })
      const value = request.postDataJSON()
      expect(value.expectedRevision).toBe(state.canvas.revision)
      state.canvas = { ...value, projectId: 'prj_a', revision: state.canvas.revision + 1 }
      return route.fulfill({ json: state.canvas })
    }
    if (path === '/client/images/catalog') return route.fulfill({ json: {
      available: true, pricingRevision: 'test-p1', maxCount: 1, maxReferences: 4,
      models: [{ id: 'image_flare', name: 'GPT Image 2.6 Flare', sizes: ['1024x1024'], qualities: ['low'], supportsReference: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: 0.05 }] }],
    } })
    if (path === '/client/tasks/estimate' || path === '/client/images/estimate') state.estimates.push(request.postDataJSON())
    return route.fallback()
  })
  return state
}

async function openVideoPicker(page: Page) {
  await page.goto('/app/create?project=prj_a')
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
  await page.getByRole('button', { name: '从资产选择', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '从资产中选择', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

async function switchProject(dialog: Locator, name: string) {
  await dialog.getByRole('combobox', { name: '项目', exact: true }).click()
  await dialog.page().getByRole('option', { name, exact: true }).click()
}

const browser = (dialog: Locator) => dialog.getByRole('region', { name: '资产浏览内容', exact: true })
const pathNavigation = (dialog: Locator) => dialog.getByRole('navigation', { name: '资产目录路径', exact: true })
const asset = (dialog: Locator, name: string) => browser(dialog).getByRole('button', { name, exact: true })
const folder = (dialog: Locator, name: string) => browser(dialog).getByRole('button', { name: `进入文件夹 ${name}`, exact: true })

async function enter(dialog: Locator, ...segments: string[]) {
  for (const segment of segments) await folder(dialog, segment).click()
}

async function expectRoot(dialog: Locator) {
  await expect(pathNavigation(dialog).getByRole('button', { name: '项目根目录', exact: true })).toHaveAttribute('aria-current', 'page')
}

async function boxes(dialog: Locator) {
  return {
    dialog: await dialog.boundingBox(),
    project: await dialog.getByRole('combobox', { name: '项目', exact: true }).boundingBox(),
    search: await dialog.getByRole('textbox', { name: '搜索图片', exact: true }).boundingBox(),
    path: await pathNavigation(dialog).boundingBox(),
    footer: await dialog.getByRole('link', { name: '管理资产', exact: true }).boundingBox(),
  }
}

function expectStable(before: Awaited<ReturnType<typeof boxes>>, after: Awaited<ReturnType<typeof boxes>>) {
  for (const control of ['dialog', 'project', 'search', 'path', 'footer'] as const) {
    expect(before[control]).not.toBeNull()
    expect(after[control]).not.toBeNull()
    for (const property of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(after[control]![property] - before[control]![property])).toBeLessThanOrEqual(0.5)
  }
}

test('real folder segments separate 人物 from 人物备份 and preserve arbitrary nested directories and eligible counts', async ({ page }) => {
  const state = await setup(page)
  state.assets.set('prj_a', initialAssets.filter(item => item.id !== 'root'))
  const dialog = await openVideoPicker(page)
  await expect(pathNavigation(dialog).getByRole('button', { name: '资产', exact: true })).toHaveAttribute('aria-current', 'page')
  await pathNavigation(dialog).getByRole('button', { name: '项目根目录', exact: true }).click()
  await expectRoot(dialog)
  await expect(folder(dialog, '资产')).toContainText('10 张')
  await enter(dialog, '资产')
  await expect(folder(dialog, '人物')).toContainText('3 张')
  await expect(folder(dialog, '人物备份')).toContainText('1 张')
  await expect(folder(dialog, '分镜稿')).toContainText('2 张')
  await expect(folder(dialog, '素材')).toContainText('2 张')
  await enter(dialog, '人物')
  await expect(asset(dialog, '旅人正面.png')).toBeVisible()
  await expect(folder(dialog, '主角')).toContainText('2 张')
  await expect(asset(dialog, '旅人备份.png')).toHaveCount(0)
  for (const name of ['转身.GIF', '轮廓.svg', '人物旁白.mp3', '人物动作.mp4']) await expect(asset(dialog, name)).toHaveCount(0)
  await enter(dialog, '主角', '侧面')
  await expect(asset(dialog, '旅人侧面.webp')).toBeVisible()
  await expect(pathNavigation(dialog).getByRole('button', { name: '侧面', exact: true })).toHaveAttribute('aria-current', 'page')
  await pathNavigation(dialog).getByRole('button', { name: '资产', exact: true }).click()
  await enter(dialog, '人物备份')
  await expect(asset(dialog, '旅人备份.png')).toBeVisible()
  await expect(asset(dialog, '旅人正面.png')).toHaveCount(0)
  await pathNavigation(dialog).getByRole('button', { name: '资产', exact: true }).click()
  await enter(dialog, '分镜稿', '人物')
  await expect(asset(dialog, '自定义旅人.png')).toBeVisible()
  await pathNavigation(dialog).getByRole('button', { name: '项目根目录', exact: true }).click()
  await expectRoot(dialog)
  expect(state.reads).toHaveLength(1)
  expect(state.paid).toEqual([])
})

test('recursive search stays inside the chosen directory, uses local name/id/sourceTask matching and keeps the dialog controls mounted', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openVideoPicker(page)
  await enter(dialog, '资产', '人物')
  const search = dialog.getByRole('textbox', { name: '搜索图片', exact: true })
  await dialog.evaluate(element => element.setAttribute('data-test-instance', 'same-dialog'))
  await search.evaluate(element => element.setAttribute('data-test-instance', 'same-search'))
  await page.evaluate(() => document.fonts.ready)
  const before = await boxes(dialog)
  const reads = [...state.reads]
  await search.pressSequentially('旅人')
  for (const name of ['旅人正面.png', '旅人近景.JPG', '旅人侧面.webp']) await expect(asset(dialog, name)).toBeVisible()
  await expect(asset(dialog, '旅人备份.png')).toHaveCount(0)
  await expect(asset(dialog, '自定义旅人.png')).toHaveCount(0)
  await expect(folder(dialog, '主角')).toHaveCount(0)
  expectStable(before, await boxes(dialog))
  await search.fill('person_side')
  await expect(asset(dialog, '旅人侧面.webp')).toBeVisible()
  await expect(browser(dialog).getByRole('button')).toHaveCount(1)
  await search.fill('tsk_source_person')
  await expect(asset(dialog, '旅人正面.png')).toBeVisible()
  await search.fill('不存在的图片')
  await expect(dialog.getByText('没有找到匹配的图片', { exact: true })).toBeVisible()
  await expect(browser(dialog).getByRole('button')).toHaveCount(0)
  expectStable(before, await boxes(dialog))
  await search.fill('')
  await expect(folder(dialog, '主角')).toBeVisible()
  await expect(asset(dialog, '旅人正面.png')).toBeVisible()
  await expect(dialog).toHaveAttribute('data-test-instance', 'same-dialog')
  await expect(search).toHaveAttribute('data-test-instance', 'same-search')
  await expect(search).toBeFocused()
  expectStable(before, await boxes(dialog))
  expect(state.reads).toEqual(reads)
  expect(state.paid).toEqual([])
})

test('a pending project switch clears local filters, hides old assets and ignores a late response after switching back', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openVideoPicker(page)
  await enter(dialog, '资产', '人物')
  await dialog.getByRole('textbox', { name: '搜索图片', exact: true }).fill('旅人')
  const projectControl = dialog.getByRole('combobox', { name: '项目', exact: true })
  await projectControl.evaluate(element => element.setAttribute('data-test-instance', 'same-project-control'))
  let release!: () => void
  state.gates.set('prj_b', new Promise<void>(resolve => { release = resolve }))
  try {
    await switchProject(dialog, '灯笼短片')
    await expect.poll(() => state.reads.some(value => value.startsWith('prj_b'))).toBe(true)
    await expect(dialog.getByRole('textbox', { name: '搜索图片', exact: true })).toHaveValue('')
    await expect(projectControl).toHaveAttribute('data-test-instance', 'same-project-control')
    await expect(asset(dialog, '旅人正面.png')).toHaveCount(0)
    await expect(asset(dialog, '旅人近景.JPG')).toHaveCount(0)
    await switchProject(dialog, '雪原短片')
    await expect(dialog.getByRole('textbox', { name: '搜索图片', exact: true })).toHaveValue('')
    await expectRoot(dialog)
    await expect(asset(dialog, '项目封面.png')).toBeVisible()
  } finally { release() }
  await expect.poll(() => state.delivered.includes('prj_b')).toBe(true)
  await expect(dialog.getByRole('combobox', { name: '项目', exact: true })).toContainText('雪原短片')
  await expect(projectControl).toHaveAttribute('data-test-instance', 'same-project-control')
  await expectRoot(dialog)
  await expect(asset(dialog, '灯笼封面.png')).toHaveCount(0)
  await expect(asset(dialog, '项目封面.png')).toBeVisible()
  expect(state.paid).toEqual([])
})

test('a failed project request cannot expose another project assets and retry reads only the current project', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openVideoPicker(page)
  await expect(asset(dialog, '项目封面.png')).toBeVisible()
  const originalProjectReads = state.reads.filter(value => value.startsWith('prj_a')).length
  state.rejected.add('prj_b')
  await switchProject(dialog, '灯笼短片')
  await expect(dialog.getByRole('alert')).toContainText('这个项目的素材暂时无法读取')
  await expect(asset(dialog, '项目封面.png')).toHaveCount(0)
  await expect(folder(dialog, '资产')).toHaveCount(0)
  state.rejected.delete('prj_b')
  await dialog.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(asset(dialog, '灯笼封面.png')).toBeVisible()
  await expectRoot(dialog)
  await expect(asset(dialog, '项目封面.png')).toHaveCount(0)
  expect(state.reads.filter(value => value.startsWith('prj_a'))).toHaveLength(originalProjectReads)
  expect(state.paid).toEqual([])
})

test('closing and reopening restores the initial project and clears the last project directory and search', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openVideoPicker(page)
  await switchProject(dialog, '灯笼短片')
  await enter(dialog, '创作参考', '道具')
  await dialog.getByRole('textbox', { name: '搜索图片', exact: true }).fill('灯笼')
  state.assets.set('prj_a', [...initialAssets, { id: 'new_upload', name: '刚上传的参考图片.png', type: 'image', folderPath: [] }])
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const preview = page.getByRole('dialog', { name: '图片预览', exact: true })
  await expect(preview).toBeVisible()
  await preview.getByRole('button', { name: '从资产选择', exact: true }).click()
  await expect(dialog.getByRole('combobox', { name: '项目', exact: true })).toContainText('雪原短片')
  await expect(dialog.getByRole('textbox', { name: '搜索图片', exact: true })).toHaveValue('')
  await expectRoot(dialog)
  await expect(asset(dialog, '项目封面.png')).toBeVisible()
  await expect(asset(dialog, '刚上传的参考图片.png')).toBeVisible()
  expect(state.reads.filter(value => value.startsWith('prj_a')).length).toBeGreaterThanOrEqual(2)
  await expect(asset(dialog, '另一项目的灯笼.png')).toHaveCount(0)
  expect(state.paid).toEqual([])
})

test('selecting an owned image preserves its real project and source task while the video estimate references the original asset ID', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openVideoPicker(page)
  await switchProject(dialog, '灯笼短片')
  await enter(dialog, '创作参考', '道具')
  await asset(dialog, '另一项目的灯笼.png').click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('img', { name: '另一项目的灯笼.png', exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const stored = db.transaction('drafts', 'readonly').objectStore('drafts').get('usr_fixture')
      stored.onsuccess = () => { db.close(); resolve((stored.result as { draft?: { images?: unknown[] } } | undefined)?.draft?.images?.[0] || null) }
      stored.onerror = () => { db.close(); reject(stored.error) }
    }
  }))).toMatchObject({ type: 'asset', id: 'foreign', projectId: 'prj_b', sourceTask: 'tsk_source_foreign' })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '图片预览', exact: true })).not.toBeVisible()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect.poll(() => state.estimates.length).toBe(1)
  expect(state.estimates[0]).toMatchObject({ projectId: 'prj_a', sourceMeta: { refs: [{ type: 'asset', id: 'foreign' }] } })
  expect(state.paid).toEqual([])
})

test('GIF remains unavailable for generation references but can be added to the canvas without creating a paid task', async ({ page }) => {
  const state = await setup(page)
  const video = await openVideoPicker(page)
  await enter(video, '资产', '人物')
  await expect(asset(video, '转身.GIF')).toHaveCount(0)
  await video.getByRole('button', { name: 'Close', exact: true }).click()
  await page.goto('/app/create/image?project=prj_a')
  await expect(page.getByRole('heading', { name: '图片画布', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '从资产添加图片', exact: true }).click()
  const canvas = page.getByRole('dialog', { name: '添加项目资产到画布', exact: true })
  await enter(canvas, '资产')
  await expect(folder(canvas, '人物')).toContainText('5 张')
  await enter(canvas, '人物')
  await asset(canvas, '转身.GIF').click()
  await expect(canvas).not.toBeVisible()
  await expect.poll(() => state.canvas.nodes.find(node => node.assetId === 'gif')).toMatchObject({ type: 'image', assetId: 'gif', assetProjectId: 'prj_a' })
  expect(state.paid).toEqual([])
})

test('short-phone folder browsing keeps the close action and footer visible while long names and nested paths stay within the dialog', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  const state = await setup(page)
  const longFolder = '自定义分镜与摄影机参考资料'
  const nested = '第二阶段_镜头资产精修'
  const longName = '极长的角色造型名称_' + 'CharacterReference'.repeat(8) + '.png'
  state.assets.set('prj_a', [...initialAssets, ...Array.from({ length: 12 }, (_, index) => ({ id: `long_${index}`, name: index ? `镜头参考 ${index}.png` : longName, type: 'image', folderPath: ['资产', longFolder, nested] }))])
  const dialog = await openVideoPicker(page)
  await enter(dialog, '资产', longFolder, nested)
  await expect(pathNavigation(dialog).getByRole('button', { name: nested, exact: true })).toBeInViewport()
  const first = asset(dialog, longName)
  await expect(first).toBeVisible()
  await expect(first).toContainText(longName)
  await expect(first).toContainText(nested)
  const close = dialog.getByRole('button', { name: 'Close', exact: true })
  const footer = dialog.getByRole('link', { name: '管理资产', exact: true })
  await expect(close).toBeInViewport({ ratio: 1 })
  await expect(footer).toBeInViewport({ ratio: 1 })
  const before = await boxes(dialog)
  await browser(dialog).evaluate(element => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }))
  await expect(browser(dialog).getByRole('button').last()).toBeInViewport()
  expectStable(before, await boxes(dialog))
  const overflow = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]')!
    return { page: document.documentElement.scrollWidth - innerWidth, dialog: dialog.scrollWidth - dialog.clientWidth }
  })
  expect(overflow).toEqual({ page: 0, dialog: 0 })
  await page.screenshot({ path: test.info().outputPath('asset-folder-browser-review.png'), animations: 'disabled' })
  await close.focus()
  await page.keyboard.press('Enter')
  await expect(dialog).not.toBeVisible()
  expect(state.paid).toEqual([])
})

test('visual asset folder picker', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openVideoPicker(page)
  await enter(dialog, '资产')
  await expect(folder(dialog, '人物')).toContainText('3 张')
  await expect(folder(dialog, '人物备份')).toContainText('1 张')
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
  await page.screenshot({ path: test.info().outputPath('asset-folder-picker-review.png'), animations: 'disabled' })
  await expect(dialog).toHaveScreenshot('asset-folder-picker.png', { animations: 'disabled' })
  expect(state.paid).toEqual([])
})

test('keyboard folder entry keeps focus in the new content and preserves the workspace scroll position', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openVideoPicker(page)
  await enter(dialog, '资产')
  const workspace = page.locator('.workspace-scroll')
  const before = await workspace.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft }))
  await folder(dialog, '人物').focus()
  await page.keyboard.press('Enter')
  await expect(folder(dialog, '主角')).toBeVisible()
  await expect(browser(dialog)).toBeFocused()
  await expect.poll(() => browser(dialog).evaluate(element => element.scrollTop)).toBe(0)
  expect(await workspace.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft }))).toEqual(before)
  await page.keyboard.press('Tab')
  expect(await browser(dialog).evaluate(element => element.contains(document.activeElement) && document.activeElement?.tagName === 'BUTTON')).toBe(true)
  await expect(dialog.getByRole('combobox', { name: '项目', exact: true })).not.toBeFocused()
  expect(await workspace.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft }))).toEqual(before)
  expect(state.paid).toEqual([])
})

import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6sV0AAAAASUVORK5CYII=', 'base64')
const items = [
  { id: 'ast_coffee', name: '咖啡杯.png', type: 'image', sourceTask: 'tsk_image_source' },
  { id: 'ast_generated', name: '阳光中的咖啡杯', type: 'image' },
  { id: 'ast_gif', name: '动作分镜.gif', type: 'image' },
  { id: 'ast_video', name: '预告片.mp4', type: 'video' },
]

async function assetApi(page: Page) {
  await mockApi(page)
  const requests: URL[] = []
  const mutations: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/v1/') && !['GET', 'HEAD'].includes(request.method())) mutations.push(path)
  })
  const project = (id: string, name: string) => ({ id, name, desc: '', createdAt: '2026-11-11', trashed: false, fileCount: 4 })
  await page.route('**/api/v1/client/projects?*', route => route.fulfill({ json: { items: [project('prj_main', '默认项目'), project('prj_art', '图片项目')], currentProjectId: 'prj_main' } }))
  await page.route('**/api/v1/client/projects/*/assets?*', route => {
    const url = new URL(route.request().url())
    requests.push(url)
    const projectId = url.pathname.split('/').at(-2)!
    const keyword = url.searchParams.get('keyword') || ''
    const type = url.searchParams.get('type') || ''
    return route.fulfill({ json: { projectId, items: items.filter(item => (!keyword || item.name.includes(keyword)) && (!type || item.type === type)).map(item => ({ ...item, size: '1 KB', time: '11-11 10:00', folderPath: ['资产', '素材'], url: `/api/v1/client/projects/${projectId}/files/${item.id}` })) } })
  })
  await page.route('**/api/v1/client/projects/*/nodes?*', route => {
    const url = new URL(route.request().url())
    requests.push(url)
    const projectId = url.pathname.split('/').at(-2)!
    return route.fulfill({ json: { path: [], folders: [], items: items.map(item => ({ ...item, size: '1 KB', time: '11-11 10:00', url: `/api/v1/client/projects/${projectId}/files/${item.id}` })) } })
  })
  await page.route('**/api/v1/client/projects/*/files/*', route => route.fulfill({ contentType: 'image/png', body: png }))
  await page.route('**/api/v1/client/images/catalog', route => route.fulfill({ json: { available: true, pricingRevision: 'image_price', maxCount: 1, maxReferences: 4, models: [{ id: 'image_flare', name: 'GPT Image 2.6 Flare', sizes: ['1536x1024'], qualities: ['low'], supportsReference: true, prices: [{ size: '1536x1024', quality: 'low', pricePerImage: .05 }] }] } }))
  await page.route('**/api/v1/client/projects/*/canvas', route => {
    const projectId = new URL(route.request().url()).pathname.split('/').at(-2)!
    if (route.request().method() === 'GET') return route.fulfill({ json: { projectId, revision: 0, nodes: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { prompt: '', modelId: 'image_flare', size: '1536x1024', quality: 'low' } } })
    const body = route.request().postDataJSON()
    return route.fulfill({ json: { ...body, projectId, revision: body.expectedRevision + 1 } })
  })
  return { requests, mutations }
}

async function expectAssetLink(link: Locator, project: string, asset: string, action: string) {
  const href = await link.getAttribute('href')
  expect(href).toBeTruthy()
  const url = new URL(href!, 'http://fixture.test')
  expect(url.pathname).toBe('/app/create/image')
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ project, fromAsset: asset, assetAction: action })
}

test('an asset keyword deep link searches the selected project immediately and survives refresh', async ({ page }) => {
  const fixture = await assetApi(page)
  await page.goto('/app/assets?project=prj_art&keyword=咖啡杯')
  await expect(page.getByRole('textbox', { name: '搜索当前项目全部文件', exact: true })).toHaveValue('咖啡杯')
  await expect(page.getByRole('button', { name: '预览 咖啡杯.png', exact: true })).toBeVisible()
  expect(fixture.requests.some(url => url.pathname.endsWith('/prj_art/assets') && url.searchParams.get('keyword') === '咖啡杯')).toBe(true)
  expect(fixture.requests.some(url => url.pathname.endsWith('/nodes'))).toBe(false)
  await page.reload()
  await expect(page.getByRole('textbox', { name: '搜索当前项目全部文件', exact: true })).toHaveValue('咖啡杯')
  await page.getByRole('button', { name: '退出项目搜索', exact: true }).click()
  await expect(page.getByRole('navigation', { name: '资产目录', exact: true })).toBeVisible()
  await expect(page).not.toHaveURL(/keyword=/)
  expect(fixture.mutations).toEqual([])
})

test('image asset menus and previews expose canvas and reference links with their real source task', async ({ page }) => {
  const fixture = await assetApi(page)
  await page.goto('/app/assets?project=prj_art')
  await page.getByRole('button', { name: '咖啡杯.png 的操作', exact: true }).click()
  await expectAssetLink(page.getByRole('menuitem', { name: '添加到画布', exact: true }), 'prj_art', 'ast_coffee', 'canvas')
  await expectAssetLink(page.getByRole('menuitem', { name: '用作参考', exact: true }), 'prj_art', 'ast_coffee', 'reference')
  await expect(page.getByRole('menuitem', { name: '来源任务', exact: true })).toHaveAttribute('href', '/app/tasks/tsk_image_source')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '预览 咖啡杯.png', exact: true }).click()
  const preview = page.getByRole('dialog', { name: '咖啡杯.png', exact: true })
  await expect(preview.getByRole('img', { name: '咖啡杯.png', exact: true })).toBeVisible()
  await expectAssetLink(preview.getByRole('link', { name: '添加到画布', exact: true }), 'prj_art', 'ast_coffee', 'canvas')
  await expectAssetLink(preview.getByRole('link', { name: '用作参考', exact: true }), 'prj_art', 'ast_coffee', 'reference')
  await expect(preview.getByRole('link', { name: '来源任务', exact: true })).toHaveAttribute('href', '/app/tasks/tsk_image_source')
  expect(fixture.mutations).toEqual([])
})

test('GIF assets can enter the canvas while unsupported reference and video actions stay absent', async ({ page }) => {
  await assetApi(page)
  await page.goto('/app/assets?project=prj_art')
  await page.getByRole('button', { name: '动作分镜.gif 的操作', exact: true }).click()
  await expectAssetLink(page.getByRole('menuitem', { name: '添加到画布', exact: true }), 'prj_art', 'ast_gif', 'canvas')
  await expect(page.getByRole('menuitem', { name: '用作参考', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '预告片.mp4 的操作', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: '添加到画布', exact: true })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: '用作参考', exact: true })).toHaveCount(0)
})

test('video reference picker accepts extensionless image assets and always links to its selected project', async ({ page }) => {
  const fixture = await assetApi(page)
  await page.goto('/app/create')
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
  await page.getByRole('button', { name: '从资产选择', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '从资产中选择', exact: true })
  await expect(picker.getByRole('button', { name: '阳光中的咖啡杯', exact: true })).toBeVisible()
  await expect(picker.getByRole('button', { name: '动作分镜.gif', exact: true })).toHaveCount(0)
  await expect(picker.getByRole('link', { name: '管理资产', exact: true })).toHaveAttribute('href', '/app/assets?project=prj_main')
  await picker.getByRole('combobox', { name: '项目', exact: true }).click()
  await page.getByRole('option', { name: '图片项目', exact: true }).click()
  await expect(picker.getByRole('link', { name: '管理资产', exact: true })).toHaveAttribute('href', '/app/assets?project=prj_art')
  expect(fixture.requests.at(-1)?.pathname).toBe('/api/v1/client/projects/prj_art/assets')
  expect(fixture.mutations).toEqual([])
})

test('canvas asset picker starts in its own project and accepts all server image assets', async ({ page }) => {
  const fixture = await assetApi(page)
  await page.goto('/app/create/image?project=prj_art')
  await page.getByRole('button', { name: '从资产添加图片', exact: true }).click()
  const picker = page.locator('.creation-asset-picker')
  await expect(picker.getByRole('combobox', { name: '项目', exact: true })).toContainText('图片项目')
  await expect(picker.getByRole('button', { name: '动作分镜.gif', exact: true })).toBeVisible()
  await expect(picker.getByRole('link', { name: '管理资产', exact: true })).toHaveAttribute('href', '/app/assets?project=prj_art')
  await picker.getByRole('combobox', { name: '项目', exact: true }).click()
  await page.getByRole('option', { name: '默认项目', exact: true }).click()
  await expect(picker.getByRole('link', { name: '管理资产', exact: true })).toHaveAttribute('href', '/app/assets?project=prj_main')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '从资产添加图片', exact: true }).click()
  await expect(picker.getByRole('combobox', { name: '项目', exact: true })).toContainText('图片项目')
  expect(fixture.requests.some(url => url.pathname.endsWith('/prj_art/assets'))).toBe(true)
  expect(fixture.mutations.filter(path => !path.endsWith('/canvas'))).toEqual([])
})

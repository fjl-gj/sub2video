import { expect, test, type Page } from '@playwright/test'
import type { ProjectSummary } from '../src/features/library/types'
import { mockApi } from './fixtures'

function projects(count: number): ProjectSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `prj_scroll_${index + 1}`,
    name: index === 0 ? '默认项目' : `短片项目 ${String(index + 1).padStart(3, '0')}`,
    desc: '', createdAt: '2026-11-13', trashed: false,
    isDefault: index === 0, fileCount: index + 1,
  }))
}

async function setup(page: Page, count: number) {
  await mockApi(page, { admin: false })
  const state = { items: projects(count), reads: [] as string[], writes: [] as string[] }
  await page.route('**/api/v1/client/projects**', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET') {
      state.writes.push(`${request.method()} ${url.pathname}`)
      return route.fulfill({ status: 500, json: { message: '测试不允许业务写入' } })
    }
    state.reads.push(url.pathname + url.search)
    if (url.pathname === '/api/v1/client/projects') return route.fulfill({ json: { items: state.items, currentProjectId: state.items[0]?.id || '' } })
    if (url.pathname.endsWith('/nodes')) return route.fulfill({ json: {
      path: [], items: [],
      folders: Array.from({ length: 20 }, (_, index) => ({ name: `素材目录 ${index + 1}`, isSystem: true, desc: '', itemCount: 0 })),
    } })
    return route.fallback()
  })
  return state
}

const panel = (page: Page) => page.getByRole('region', { name: '项目列表', exact: true })
const list = (page: Page) => page.getByRole('region', { name: '项目滚动列表', exact: true })
const openProject = (page: Page, name: string) => list(page).getByRole('button', { name: `打开项目 ${name}`, exact: true })

async function openAssets(page: Page, count: number) {
  await page.goto('/app/assets')
  await expect(list(page).getByRole('button', { name: /^打开项目 / })).toHaveCount(count)
  await expect(page.getByRole('combobox', { name: '选择项目', exact: true })).toContainText('默认项目')
  await expect(page.getByRole('button', { name: '打开文件夹 素材目录 1', exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

async function geometry(page: Page) {
  return page.evaluate(() => {
    const workspace = document.querySelector('.workspace-scroll')!
    const toolbar = document.querySelector('.library-toolbar')!
    const projectList = document.querySelector('[aria-label="项目滚动列表"]')!
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height }
    }
    return { workspaceTop: workspace.scrollTop, workspaceLeft: workspace.scrollLeft, toolbar: rect(toolbar), list: rect(projectList) }
  })
}

function expectUnmoved(before: Awaited<ReturnType<typeof geometry>>, after: Awaited<ReturnType<typeof geometry>>) {
  expect(Math.abs(after.workspaceTop - before.workspaceTop)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(after.workspaceLeft - before.workspaceLeft)).toBeLessThanOrEqual(0.5)
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(after.toolbar[key] - before.toolbar[key])).toBeLessThanOrEqual(0.5)
    expect(Math.abs(after.list[key] - before.list[key])).toBeLessThanOrEqual(0.5)
  }
}

async function wheelToEnd(page: Page) {
  await list(page).hover()
  const remaining = await list(page).evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)
  await page.mouse.wheel(0, remaining)
  await expect.poll(() => list(page).evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
}

test('one hundred projects scroll locally without moving the asset filters and the last project remains selectable', async ({ page }) => {
  const state = await setup(page, 100)
  await openAssets(page, 100)
  const before = await geometry(page)
  const size = await list(page).evaluate(element => ({ height: element.clientHeight, scrollHeight: element.scrollHeight }))
  expect(size.height).toBeLessThanOrEqual(224)
  expect(size.scrollHeight).toBeGreaterThan(size.height)
  await page.screenshot({ path: test.info().outputPath('many-projects-review.png'), animations: 'disabled' })
  await list(page).hover()
  await page.mouse.wheel(0, 144)
  await expect.poll(() => list(page).evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  expectUnmoved(before, await geometry(page))
  await wheelToEnd(page)
  await expect(openProject(page, state.items[99].name)).toBeInViewport()
  expectUnmoved(before, await geometry(page))
  await openProject(page, state.items[99].name).click()
  await expect(openProject(page, state.items[99].name)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('combobox', { name: '选择项目', exact: true })).toContainText(state.items[99].name)
  await expect.poll(() => state.reads.some(path => path.includes('/prj_scroll_100/nodes'))).toBe(true)
  expectUnmoved(before, await geometry(page))
  await expect(page).toHaveURL(url => url.searchParams.get('project') === 'prj_scroll_100')
  expect(state.writes).toEqual([])
})

test('keyboard navigation can reach and select the last of forty project rows', async ({ page }) => {
  const state = await setup(page, 40)
  await openAssets(page, 40)
  await page.getByRole('textbox', { name: '搜索项目', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(list(page)).toBeFocused()
  const before = await geometry(page)
  await page.keyboard.press('End')
  await expect.poll(() => list(page).evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  expectUnmoved(before, await geometry(page))
  await page.keyboard.press('Home')
  await expect.poll(() => list(page).evaluate(element => element.scrollTop)).toBe(0)
  // Default has one button, each ordinary row has selection and a menu.
  for (let index = 0; index < 78; index++) await page.keyboard.press('Tab')
  const last = openProject(page, state.items[39].name)
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport()
  expectUnmoved(before, await geometry(page))
  await page.keyboard.press('Enter')
  await expect(last).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => state.reads.some(path => path.includes('/prj_scroll_40/nodes'))).toBe(true)
  expect(state.writes).toEqual([])
})

test('the last project menu stays reachable and cancellation preserves default project protection', async ({ page }) => {
  const state = await setup(page, 40)
  await openAssets(page, 40)
  await expect(panel(page).getByText('默认项目', { exact: true })).toHaveCount(2)
  await expect(panel(page).getByRole('button', { name: '默认项目 的项目操作', exact: true })).toHaveCount(0)
  await expect(openProject(page, '默认项目')).toContainText('1 个文件 · 2026-11-13')
  await wheelToEnd(page)
  const trigger = panel(page).getByRole('button', { name: `${state.items[39].name} 的项目操作`, exact: true })
  const before = await geometry(page)
  await trigger.click()
  const action = page.getByRole('menuitem', { name: '移入回收站', exact: true })
  await expect(action).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).not.toBeVisible()
  await expect(trigger).toBeFocused()
  expectUnmoved(before, await geometry(page))
  await trigger.click()
  await action.click()
  const dialog = page.getByRole('dialog', { name: '将项目移入回收站？', exact: true })
  await expect(dialog).toContainText(state.items[39].name)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(openProject(page, state.items[39].name)).toHaveCount(1)
  expect(state.writes).toEqual([])
})

test('project search filters locally without changing the current asset project and clears to usable rows', async ({ page }) => {
  const state = await setup(page, 100)
  await openAssets(page, 100)
  const originalReads = [...state.reads]
  const originalUrl = page.url()
  const search = page.getByRole('textbox', { name: '搜索项目', exact: true })
  await search.fill(state.items[99].name)
  await expect(list(page).getByRole('button', { name: /^打开项目 / })).toHaveCount(1)
  await expect(openProject(page, state.items[99].name)).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('combobox', { name: '选择项目', exact: true })).toContainText('默认项目')
  await expect(page.getByRole('textbox', { name: '搜索当前项目全部文件', exact: true })).toHaveValue('')
  await search.fill('不存在的项目-404')
  await expect(list(page).getByRole('button', { name: /^打开项目 / })).toHaveCount(0)
  const clear = page.getByRole('button', { name: '清空项目搜索', exact: true })
  await expect(clear).toBeVisible()
  expect(state.reads).toEqual(originalReads)
  expect(page.url()).toBe(originalUrl)
  await clear.click()
  await expect(search).toHaveValue('')
  await expect(list(page).getByRole('button', { name: /^打开项目 / })).toHaveCount(100)
  await expect(openProject(page, '默认项目')).toHaveAttribute('aria-pressed', 'true')
  expect(state.reads).toEqual(originalReads)
  await openProject(page, state.items[1].name).click()
  await expect(openProject(page, state.items[1].name)).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => state.reads.some(path => path.includes('/prj_scroll_2/nodes'))).toBe(true)
  expect(state.writes).toEqual([])
})

test('long project names remain accessible without horizontal overflow on narrow phones', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  const state = await setup(page, 2)
  const name = '电影分镜创作项目_' + 'ExtremelyLongUnbrokenProjectName'.repeat(8)
  state.items[1].name = name
  await openAssets(page, 2)
  const item = openProject(page, name)
  await expect(item).toBeVisible()
  await expect(item).toContainText(name)
  const geometry = await page.evaluate(() => {
    const workspace = document.querySelector('.workspace-scroll')!
    const list = document.querySelector('[aria-label="项目滚动列表"]')!
    return { document: document.documentElement.scrollWidth - innerWidth, workspace: workspace.scrollWidth - workspace.clientWidth, list: list.scrollWidth - list.clientWidth }
  })
  expect(geometry).toEqual({ document: 0, workspace: 0, list: 0 })
  await item.click()
  await expect(item).toHaveAttribute('aria-pressed', 'true')
  const menu = panel(page).getByRole('button', { name: `${name} 的项目操作`, exact: true })
  await expect(menu).toBeInViewport()
  await menu.click()
  await expect(page.getByRole('menuitem', { name: '移入回收站', exact: true })).toBeInViewport()
  await page.keyboard.press('Escape')
  expect(state.writes).toEqual([])
})

test('one or two projects use their natural height without a forced internal scrollbar', async ({ page }) => {
  const state = await setup(page, 2)
  const all = [...state.items]
  const heights: number[] = []
  for (const count of [1, 2]) {
    state.items = all.slice(0, count)
    await openAssets(page, count)
    const dimensions = await list(page).evaluate(element => ({ height: element.clientHeight, content: element.scrollHeight, top: element.scrollTop }))
    expect(dimensions.content - dimensions.height).toBeLessThanOrEqual(1)
    expect(dimensions.top).toBe(0)
    expect(dimensions.height).toBeLessThan(208)
    heights.push(dimensions.height)
    await expect(openProject(page, '默认项目')).toHaveAttribute('aria-pressed', 'true')
  }
  expect(heights[1]).toBeGreaterThan(heights[0])
  expect(state.writes).toEqual([])
})

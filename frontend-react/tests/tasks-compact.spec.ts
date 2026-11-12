import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

const serverOrder = [7, 2, 9, 1, 10, 3, 8, 4, 6, 5]
const records = [...serverOrder, ...serverOrder.map(value => value + 10)].map(value => ({
  ...fixtureTask,
  id: `tsk_compact_${value}`,
  title: `任务 ${value}`,
  kind: value % 2 ? 'image' : 'video',
  mode: value % 2 ? '图片创作' : '文生视频',
  status: value > 10 ? '失败' : '已完成',
  imageParams: value % 2 ? { modelId: 'image_flare', modelCode: 'gpt-image-2.6-flare', size: '1536x1024', quality: 'low', count: 1 } : undefined,
}))
const results = (page: Page) => page.getByRole('region', { name: '任务列表', exact: true })
const workspace = (page: Page) => page.getByRole('region', { name: '页面内容', exact: true, includeHidden: true })

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

async function taskApi(page: Page, delayed?: Promise<void>) {
  await mockApi(page)
  const requests: URL[] = []
  await page.route('**/api/v1/client/tasks?*', async route => {
    const url = new URL(route.request().url())
    requests.push(url)
    const status = url.searchParams.get('status')
    if (status === '失败') await delayed
    const kind = url.searchParams.get('kind')
    const keyword = url.searchParams.get('keyword') || ''
    const scope = records.filter(item => (!kind || item.kind === kind) && (!keyword || item.title.includes(keyword)))
    const matching = scope.filter(item => !status || item.status === status)
    const current = Number(url.searchParams.get('page') || 1)
    const size = Number(url.searchParams.get('pageSize') || 10)
    const counts = Object.fromEntries(['全部', '排队中', '生成中', '已完成', '失败'].map(value => [value, value === '全部' ? scope.length : scope.filter(item => item.status === value).length]))
    return route.fulfill({ json: { items: matching.slice((current - 1) * size, current * size), total: matching.length, page: current, pageSize: size, counts } })
  })
  return requests
}

async function ready(page: Page) {
  await expect(results(page)).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('.task-tile')).toHaveCount(10)
  await page.evaluate(() => document.fonts.ready)
}

async function fixedGeometry(page: Page) {
  return page.locator('.task-page-controls, .workspace-header').evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect()
    return { x: box.x, y: box.y, width: box.width, height: box.height }
  }))
}

async function expectOnlyResultsScroll(page: Page) {
  const geometry = await page.evaluate(() => {
    const workspace = document.querySelector('.workspace-scroll')!
    return {
      documentX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      documentY: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - innerHeight,
      outerX: workspace.scrollWidth - workspace.clientWidth,
      outerY: workspace.scrollHeight - workspace.clientHeight,
      outerTop: workspace.scrollTop,
      owners: [workspace, ...workspace.querySelectorAll('*')].filter(element => /^(auto|scroll)$/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1).map(element => element.classList.contains('task-results') ? 'results' : element.className),
    }
  })
  expect(geometry.documentX).toBeLessThanOrEqual(1)
  expect(geometry.documentY).toBeLessThanOrEqual(1)
  expect(geometry.outerX).toBeLessThanOrEqual(1)
  expect(geometry.outerY).toBeLessThanOrEqual(1)
  expect(geometry.outerTop).toBe(0)
  expect(geometry.owners).toEqual(['results'])
}

test('compact tasks use four desktop columns, two tablet columns and one phone column without reordering server results', async ({ page }) => {
  const requests = await taskApi(page)
  for (const viewport of [
    { width: 1440, height: 1000, columns: 4 }, { width: 1280, height: 720, columns: 4 },
    { width: 1024, height: 768, columns: 2 }, { width: 768, height: 1024, columns: 2 },
    { width: 390, height: 844, columns: 1 }, { width: 320, height: 568, columns: 1 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await page.goto('/app/tasks')
    await ready(page)
    expect(await page.locator('.task-gallery').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(viewport.columns)
    expect(await page.locator('.task-tile-title').allTextContents()).toEqual(serverOrder.map(value => `任务 ${value}`))
    if (viewport.width === 1440) expect((await page.locator('.task-tile').first().boundingBox())!.width).toBeLessThan(300)
    const cover = await page.locator('.task-cover').first().boundingBox()
    expect(cover!.width / cover!.height).toBeCloseTo(16 / 9, 1)
    expect((await results(page).boundingBox())!.height).toBeGreaterThan(80)
  }
  expect(requests.every(url => !url.searchParams.has('sort') && !url.searchParams.has('order'))).toBe(true)
})

test('compact image tasks display the list API resolution when detailed image parameters are absent', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/v1/client/tasks?*', route => route.fulfill({ json: {
    items: [{ ...fixtureTask, kind: 'image', mode: '图片创作', duration: '1 张', resolution: '1536x1024' }],
    total: 1, page: 1, pageSize: 10, counts: { 全部: 1, 排队中: 0, 生成中: 0, 已完成: 1, 失败: 0 },
  } }))
  await page.goto('/app/tasks')
  await expect(page.locator('.task-tile-specification')).toHaveText('1 张 · 1536x1024')
})

test('task controls stay fixed while the sole result region reaches the last card and pagination by keyboard and wheel', async ({ page }, testInfo) => {
  await taskApi(page)
  await page.setViewportSize(testInfo.project.name === 'desktop' ? { width: 1280, height: 720 } : { width: 320, height: 568 })
  await page.goto('/app/tasks')
  await ready(page)
  await expectOnlyResultsScroll(page)
  const fixed = await fixedGeometry(page)
  await results(page).focus()
  await page.keyboard.press('PageDown')
  await expect.poll(() => results(page).evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await page.keyboard.press('Control+End')
  await expect.poll(() => results(page).evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
  await expect(page.getByRole('link', { name: '任务 5', exact: true })).toBeInViewport()
  await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeInViewport()
  expect(await fixedGeometry(page)).toEqual(fixed)
  await page.keyboard.press('Control+Home')
  await expect.poll(() => results(page).evaluate(element => element.scrollTop)).toBe(0)
  await results(page).hover()
  await page.mouse.wheel(0, 10000)
  await expect.poll(() => results(page).evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
  expect(await fixedGeometry(page)).toEqual(fixed)
  await expectOnlyResultsScroll(page)
  await expect(page.getByRole('textbox', { name: '搜索全部任务', exact: true })).toBeInViewport()
})

test('retained task results keep their scroll while waiting, matching filters reset to the start, and background refresh keeps position', async ({ page }) => {
  const response = gate()
  const requests = await taskApi(page, response.ready)
  await page.setViewportSize({ width: 390, height: 568 })
  try {
    await page.goto('/app/tasks')
    await ready(page)
    await results(page).evaluate(element => { element.scrollTop = element.scrollHeight })
    const before = await results(page).evaluate(element => element.scrollTop)
    expect(before).toBeGreaterThan(0)
    const fixed = await fixedGeometry(page)
    await page.getByRole('button', { name: '刷新任务', exact: true }).click()
    await expect.poll(() => requests.length).toBe(2)
    await expect(results(page)).toHaveAttribute('aria-busy', 'false')
    expect(await results(page).evaluate(element => element.scrollTop)).toBe(before)
    await page.locator('.task-tile').first().evaluate(element => Reflect.set(window, 'retainedCompactTask', element))
    const failed = page.locator('.task-filters').getByRole('button', { name: /^失败/ })
    await failed.scrollIntoViewIfNeeded()
    await failed.click()
    await expect.poll(() => requests.at(-1)?.searchParams.get('status')).toBe('失败')
    await expect(results(page)).toHaveAttribute('aria-busy', 'true')
    expect(await results(page).evaluate(element => element.scrollTop)).toBe(before)
    expect(await page.locator('.task-tile').first().evaluate(element => element === Reflect.get(window, 'retainedCompactTask') && !!element.closest('[inert]'))).toBe(true)
    expect(await fixedGeometry(page)).toEqual(fixed)
    response.release()
    await expect(results(page)).toHaveAttribute('aria-busy', 'false')
    await expect.poll(() => results(page).evaluate(element => element.scrollTop)).toBe(0)
    await expect(page.getByRole('link', { name: '查看 任务 17', exact: true })).toBeInViewport()
    await expect(workspace(page)).toHaveJSProperty('scrollTop', 0)
  } finally {
    response.release()
  }
})

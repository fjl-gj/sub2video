import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'
import type { TaskItem, TaskList } from '../src/features/tasks/types'

const counts = { 全部: 3, 排队中: 0, 生成中: 0, 已完成: 1, 失败: 2 }
const statuses = Object.keys(counts)
const initialTasks: TaskItem[] = [
  { ...fixtureTask, id: 'tsk_complete', title: '完成的海岸镜头', status: '已完成' },
  { ...fixtureTask, id: 'tsk_failed_1', title: '失败的街景镜头', status: '失败' },
  { ...fixtureTask, id: 'tsk_failed_2', title: '失败的人像镜头', status: '失败' },
]

function list(items: TaskItem[]): TaskList {
  return { items, total: items.length, page: 1, pageSize: 10, counts }
}

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

function statusButton(page: Page, status: string) {
  return page.locator('.task-filters').getByRole('button', { name: new RegExp(`^${status}(?:\\s|\\d|$)`) })
}

async function filterGeometry(page: Page) {
  return page.locator('.task-filters button').evaluateAll(buttons => buttons.map(button => {
    const box = button.getBoundingClientRect()
    return { x: box.x, y: box.y, width: box.width, height: box.height }
  }))
}

async function expectSameFilters(page: Page, before: Awaited<ReturnType<typeof filterGeometry>>) {
  const after = await filterGeometry(page)
  expect(after).toHaveLength(before.length)
  after.forEach((box, index) => {
    for (const key of ['x', 'y', 'width', 'height'] as const) expect(box[key]).toBeCloseTo(before[index][key], 1)
  })
}

async function filterText(page: Page) {
  return (await page.locator('.task-filters button').allTextContents()).map(text => text.replace(/\s+/g, '').trim())
}

async function prepareFilterClick(page: Page, status: string) {
  const target = statusButton(page, status)
  await target.scrollIntoViewIfNeeded()
  const filters = page.locator('.task-filters')
  await expect.poll(() => filters.evaluate(async element => {
    const before = element.scrollLeft
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    return element.scrollLeft === before
  })).toBe(true)
  return { target, filters, scrollLeft: await filters.evaluate(element => element.scrollLeft) }
}

test('a delayed task filter retains counts, button geometry and existing results without reloading', async ({ page }) => {
  await mockApi(page)
  const response = gate()
  let requested = false
  let documents = 0
  page.on('request', request => { if (request.resourceType() === 'document') documents += 1 })
  await page.route('**/api/v1/client/tasks**', async route => {
    if (new URL(route.request().url()).searchParams.get('status') === '失败') {
      requested = true
      await response.ready
      return route.fulfill({ json: list(initialTasks.slice(1)) })
    }
    return route.fulfill({ json: list(initialTasks) })
  })
  try {
    await page.goto('/app/tasks')
    const oldCard = page.locator('.task-tile').filter({ hasText: '完成的海岸镜头' })
    await expect(oldCard).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const prepared = await prepareFilterClick(page, '失败')
    const before = await filterGeometry(page)
    const beforeText = await filterText(page)
    const galleryHeight = await page.locator('.task-gallery').evaluate(element => element.getBoundingClientRect().height)
    await page.evaluate(() => {
      Reflect.set(window, 'stableTaskShell', document.querySelector('.workspace-shell'))
      Reflect.set(window, 'stableTaskCard', document.querySelector('.task-tile'))
    })
    await prepared.target.click()
    await expect.poll(() => requested).toBe(true)
    const results = page.getByRole('region', { name: '任务列表', exact: true })
    await expect(results).toHaveAttribute('aria-busy', 'true')
    await expect(oldCard).toHaveCount(1)
    expect(await page.evaluate(() => Reflect.get(window, 'stableTaskCard') === document.querySelector('.task-tile'))).toBe(true)
    expect(await page.evaluate(() => Reflect.get(window, 'stableTaskShell') === document.querySelector('.workspace-shell'))).toBe(true)
    await expect(page.locator('.task-gallery [data-slot="skeleton"]')).toHaveCount(0)
    expect(await page.locator('.task-gallery').evaluate(element => element.getBoundingClientRect().height)).toBeCloseTo(galleryHeight, 1)
    expect(await filterText(page)).toEqual(beforeText)
    await expect(prepared.filters).toHaveJSProperty('scrollLeft', prepared.scrollLeft)
    await expectSameFilters(page, before)
    const cover = oldCard.locator('.task-cover')
    expect(await cover.evaluate(element => !!element.closest('[inert]') || element.getAttribute('aria-disabled') === 'true')).toBe(true)
    const coverBox = await cover.boundingBox()
    if (!coverBox) throw new Error('The retained task cover has no measurable bounds')
    await page.mouse.click(coverBox.x + coverBox.width / 2, coverBox.y + coverBox.height / 2)
    await expect(page).toHaveURL(/\/app\/tasks$/)
    expect(documents).toBe(1)
    response.release()
    await expect(results).toHaveAttribute('aria-busy', 'false')
    await expect(page.getByText('完成的海岸镜头', { exact: true })).toHaveCount(0)
    await expect(page.getByText('失败的街景镜头', { exact: true })).toBeVisible()
    await expect(statusButton(page, '失败')).toHaveAttribute('aria-pressed', 'true')
    await expect(prepared.filters).toHaveJSProperty('scrollLeft', prepared.scrollLeft)
    await expectSameFilters(page, before)
    expect(documents).toBe(1)
  } finally {
    response.release()
  }
})

test('rapid task filters cancel the obsolete request and retain the latest selection', async ({ page }) => {
  await mockApi(page)
  const complete = gate()
  const failed = gate()
  const completeHandled = gate()
  const requested = new Set<string>()
  const completedResponses: number[] = []
  page.on('response', response => {
    if (new URL(response.url()).searchParams.get('status') === '已完成') completedResponses.push(response.status())
  })
  await page.route('**/api/v1/client/tasks**', async route => {
    const status = new URL(route.request().url()).searchParams.get('status')
    if (status === '已完成') {
      requested.add(status)
      await complete.ready
      try {
        await route.fulfill({ json: list([initialTasks[0]]) })
      } finally {
        completeHandled.release()
      }
      return
    }
    if (status === '失败') {
      requested.add(status)
      await failed.ready
      return route.fulfill({ json: list(initialTasks.slice(1)) })
    }
    return route.fulfill({ json: list(initialTasks) })
  })
  try {
    await page.goto('/app/tasks')
    await expect(page.getByText('完成的海岸镜头', { exact: true })).toBeVisible()
    await statusButton(page, '已完成').click()
    await expect.poll(() => requested.has('已完成')).toBe(true)
    const cancelled = page.waitForEvent('requestfailed', request => new URL(request.url()).searchParams.get('status') === '已完成')
    await statusButton(page, '失败').click()
    await expect.poll(() => requested.has('失败')).toBe(true)
    const cancelledRequest = await cancelled
    expect(cancelledRequest.failure()?.errorText).toMatch(/abort|cancel/i)
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'true')
    expect(await page.locator('.task-tile').first().evaluate(element => !!element.closest('[inert]'))).toBe(true)
    failed.release()
    await expect(page.getByText('完成的海岸镜头', { exact: true })).toHaveCount(0)
    await expect(page.getByText('失败的街景镜头', { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
    complete.release()
    await completeHandled.ready
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(statusButton(page, '失败')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('完成的海岸镜头', { exact: true })).toHaveCount(0)
    await expect(page.getByText('失败的街景镜头', { exact: true })).toBeVisible()
    await expect(page.locator('.task-tile')).toHaveCount(2)
    expect(completedResponses).toEqual([])
  } finally {
    complete.release()
    failed.release()
  }
})

test('failed task filters keep counters stable and retry the selected status truthfully', async ({ page }) => {
  await mockApi(page)
  let attempts = 0
  await page.route('**/api/v1/client/tasks**', async route => {
    if (new URL(route.request().url()).searchParams.get('status') !== '失败') return route.fulfill({ json: list(initialTasks) })
    attempts += 1
    if (attempts === 1) return route.fulfill({ status: 503, json: { message: '筛选暂时不可用' } })
    return route.fulfill({ json: list(initialTasks.slice(1)) })
  })
  await page.goto('/app/tasks')
  await expect(page.getByText('完成的海岸镜头', { exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const prepared = await prepareFilterClick(page, '失败')
  const before = await filterGeometry(page)
  await prepared.target.click()
  await expect(page.getByText('筛选暂时不可用', { exact: true })).toBeVisible()
  await expect(statusButton(page, '失败')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
  expect(await filterText(page)).toEqual(statuses.map(status => status + '—'))
  await expect(prepared.filters).toHaveJSProperty('scrollLeft', prepared.scrollLeft)
  await expectSameFilters(page, before)
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByText('筛选暂时不可用', { exact: true })).toHaveCount(0)
  await expect(page.getByText('完成的海岸镜头', { exact: true })).toHaveCount(0)
  await expect(page.getByText('失败的街景镜头', { exact: true })).toBeVisible()
  await expect(page.locator('.task-tile')).toHaveCount(2)
  expect(attempts).toBe(2)
  await expect(prepared.filters).toHaveJSProperty('scrollLeft', prepared.scrollLeft)
  await expectSameFilters(page, before)
})

test('initial task counts reserve their width while unknown and fill without moving the filter row', async ({ page }) => {
  await mockApi(page)
  const response = gate()
  let requested = false
  await page.route('**/api/v1/client/tasks**', async route => {
    requested = true
    await response.ready
    return route.fulfill({ json: list(initialTasks) })
  })
  try {
    await page.goto('/app/tasks')
    await expect.poll(() => requested).toBe(true)
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'true')
    await page.evaluate(() => document.fonts.ready)
    await expect(page.locator('.task-filters button')).toHaveCount(5)
    expect(await filterText(page)).toEqual(statuses.map(status => status + '—'))
    const before = await filterGeometry(page)
    response.release()
    await expect(page.getByText('完成的海岸镜头', { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
    expect(await filterText(page)).toEqual(statuses.map(status => status + counts[status as keyof typeof counts]))
    await expectSameFilters(page, before)
  } finally {
    response.release()
  }
})

test('narrow task layouts keep horizontal scrolling inside the status filters', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/v1/client/tasks**', route => {
    const failed = new URL(route.request().url()).searchParams.get('status') === '失败'
    return route.fulfill({ json: list(failed ? initialTasks.slice(1) : initialTasks) })
  })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/app/tasks')
    await expect(page.getByText('完成的海岸镜头', { exact: true })).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const layout = await page.evaluate(() => {
      const main = document.querySelector('.workspace-main')!
      const mainBox = main.getBoundingClientRect()
      const mainStyle = getComputedStyle(main)
      const left = mainBox.left + parseFloat(mainStyle.paddingLeft)
      const right = mainBox.right - parseFloat(mainStyle.paddingRight)
      const scroll = document.querySelector('.workspace-scroll')!
      const header = document.querySelector('.workspace-header')!.getBoundingClientRect()
      return {
        left,
        right,
        scrollWidth: scroll.scrollWidth,
        clientWidth: scroll.clientWidth,
        documentWidth: document.documentElement.scrollWidth,
        documentHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        header: { y: header.y, height: header.height },
        surfaces: ['.task-page', '.task-toolbar', '[aria-label="任务列表"]', '.task-gallery'].map(selector => {
          const box = document.querySelector(selector)!.getBoundingClientRect()
          return { selector, left: box.left, right: box.right, width: box.width }
        }),
      }
    })
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1)
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1)
    expect(layout.documentHeight).toBeLessThanOrEqual(layout.viewportHeight + 1)
    expect(layout.header.y).toBeCloseTo(0, 0)
    expect(layout.header.height).toBeCloseTo(56, 0)
    for (const surface of layout.surfaces) {
      expect(surface.left, surface.selector).toBeGreaterThanOrEqual(layout.left - 1)
      expect(surface.right, surface.selector).toBeLessThanOrEqual(layout.right + 1)
      expect(surface.width, surface.selector).toBeLessThanOrEqual(layout.right - layout.left + 1)
    }
    const filters = page.locator('.task-filters')
    await filters.hover()
    await page.mouse.wheel(1000, 0)
    await expect.poll(() => filters.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
    const last = statusButton(page, '失败')
    const filterBox = await filters.boundingBox()
    const lastBox = await last.boundingBox()
    if (!filterBox || !lastBox) throw new Error('The status filter bounds are unavailable')
    expect(lastBox.x).toBeGreaterThanOrEqual(filterBox.x - 1)
    expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(filterBox.x + filterBox.width + 1)
    await last.click()
    await expect(last).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('完成的海岸镜头', { exact: true })).toHaveCount(0)
    await expect(page.getByText('失败的街景镜头', { exact: true })).toBeVisible()
    expect(await page.locator('.workspace-scroll').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  }
})

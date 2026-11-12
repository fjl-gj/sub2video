import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

const customer = {
  id: 'cus_scroll', email: 'scroll@example.test', displayName: '滚动验收客户',
  role: 'user', status: 'active', balance: 256, taskCount: 1,
  createdAt: '2026-11-10T02:00:00Z',
}
const supplier = {
  id: 'sup_scroll', code: 'scroll', name: '滚动验收供应商',
  baseUrl: 'https://supplier.example.test', enabled: true, hasToken: true, status: '就绪',
}

const content = (page: Page) => page.getByRole('region', { name: '页面内容', exact: true, includeHidden: true })

async function expectDocumentContained(page: Page) {
  const size = await page.evaluate(() => ({
    width: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    viewportWidth: innerWidth, viewportHeight: innerHeight, x: scrollX, y: scrollY,
  }))
  expect(size.width).toBeLessThanOrEqual(size.viewportWidth + 1)
  expect(size.height).toBeLessThanOrEqual(size.viewportHeight + 1)
  expect(size.x).toBe(0)
  expect(size.y).toBe(0)
  expect(await content(page).evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
}

async function verticalOwners(page: Page) {
  return content(page).evaluate(workspace => [workspace, ...workspace.querySelectorAll('*')]
    .filter(element => {
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && /^(auto|scroll)$/.test(style.overflowY)
        && element.scrollHeight > element.clientHeight + 1
    })
    .map(element => element === workspace ? 'workspace' : element.classList.contains('task-results') ? 'task-results' : `${element.tagName.toLowerCase()}.${element.className}`))
}

async function expectHeaderUnmoved(page: Page, original: { y: number; height: number }) {
  const box = await page.locator('.workspace-header').boundingBox()
  expect(box).not.toBeNull()
  expect(box!.y).toBe(original.y)
  expect(box!.height).toBe(original.height)
  expect(box!.height).toBe(56)
}

async function expectInside(control: Locator, container: Locator) {
  await expect(control).toBeInViewport()
  const box = await control.boundingBox()
  const outer = await container.boundingBox()
  expect(box).not.toBeNull()
  expect(outer).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(outer!.x - 1)
  expect(box!.y).toBeGreaterThanOrEqual(outer!.y - 1)
  expect(box!.x + box!.width).toBeLessThanOrEqual(outer!.x + outer!.width + 1)
  expect(box!.y + box!.height).toBeLessThanOrEqual(outer!.y + outer!.height + 1)
}

async function mockList(page: Page, path: string, items: unknown[]) {
  await page.route(`**/api/v1${path}?*`, route => {
    const url = new URL(route.request().url())
    return route.fulfill({ json: {
      items, total: items.length, page: Number(url.searchParams.get('page') || 1),
      pageSize: Number(url.searchParams.get('pageSize') || 20),
      ...(path === '/client/tasks' ? { counts: { 全部: items.length, 排队中: 0, 生成中: 0, 已完成: items.length, 失败: 0 } } : {}),
    } })
  })
}

const entries = [
  { path: '/app/create', portal: 'client', title: '视频创作', ready: async (page: Page) => {
    await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toBeEnabled()
    await expect(page.getByRole('heading', { name: '提示词模板', exact: true })).toBeVisible()
  } },
  { path: '/app/tasks', portal: 'client', title: '任务', ready: async (page: Page) => {
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
    await expect(page.getByRole('link', { name: fixtureTask.title, exact: true })).toBeVisible()
  } },
  { path: '/app/assets', portal: 'client', title: '资产', ready: async (page: Page) => {
    await expect(page.getByRole('button', { name: '打开文件夹 资产', exact: true })).toBeVisible()
  } },
  { path: '/app/wallet', portal: 'client', title: '钱包', ready: async (page: Page) => {
    await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
    await expect(page.getByText('任务消费', { exact: true })).toBeVisible()
  } },
  { path: '/admin/suppliers', portal: 'admin', title: '供应商', ready: async (page: Page) => {
    await expect(page.getByRole('button', { name: '配置 AutoDL', exact: true })).toBeVisible()
  } },
  { path: '/admin/customers', portal: 'admin', title: '客户', ready: async (page: Page) => {
    await expect(page.getByRole('cell', { name: /creator@example.test/ })).toBeVisible()
  } },
  { path: '/admin/tasks', portal: 'admin', title: '任务', ready: async (page: Page) => {
    await expect(page.getByRole('cell', { name: new RegExp(fixtureTask.title) })).toBeVisible()
  } },
] as const

for (const entry of entries) {
  test(`global scroll: ${entry.path} contains short content without a desktop scroll rail`, async ({ page }, testInfo) => {
    const desktop = testInfo.project.name === 'desktop'
    if (desktop) await page.setViewportSize({ width: 1440, height: 900 })
    // Each entry has its own authenticated fixture; neither portal borrows the other session.
    await mockApi(page, { portal: entry.portal })
    await page.goto(entry.path)
    await expect(page.getByRole('heading', { name: entry.title, exact: true }).first()).toBeVisible()
    await entry.ready(page)
    await page.evaluate(() => document.fonts.ready)
    await expectDocumentContained(page)
    const owners = await verticalOwners(page)
    if (desktop) expect(owners).toEqual([])
    else expect(owners.every(owner => owner === 'workspace')).toBe(true)
  })
}

test('global scroll: seven administration rows and pagination fit a 1280 by 720 desktop', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'This is the ordinary short desktop contract; mobile keeps necessary vertical scrolling.')
  await page.setViewportSize({ width: 1280, height: 720 })
  await mockApi(page, { portal: 'admin' })
  const records = Array.from({ length: 7 }, (_, index) => index + 1)
  await mockList(page, '/admin/suppliers', records.map(id => ({ ...supplier, id: `sup_${id}`, code: `scroll_${id}`, name: `供应商 ${id}` })))
  await mockList(page, '/admin/customers', records.map(id => ({ ...customer, id: `cus_${id}`, displayName: `客户 ${id}`, email: `customer${id}@example.test` })))
  await mockList(page, '/admin/tasks', records.map(id => ({ ...fixtureTask, id: `tsk_${id}`, title: `任务 ${id}` })))
  for (const path of ['/admin/suppliers', '/admin/customers', '/admin/tasks']) {
    await test.step(path, async () => {
      await page.goto(path)
      await expect(page.locator('tbody tr')).toHaveCount(7)
      await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
      await page.evaluate(() => document.fonts.ready)
      await expect(page.getByText('共 7 条记录', { exact: true })).toBeInViewport()
      await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeInViewport()
      await expectDocumentContained(page)
      expect(await verticalOwners(page)).toEqual([])
    })
  }
})

for (const portal of ['client', 'admin'] as const) {
  test(`global scroll: ${portal} long content remains reachable by keyboard and wheel in its single scroll region`, async ({ page }) => {
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 560 })
    await mockApi(page, { portal })
    const path = portal === 'client' ? '/app/tasks' : '/admin/customers'
    if (portal === 'client') await mockList(page, '/client/tasks', Array.from({ length: 10 }, (_, index) => ({
      ...fixtureTask, id: `tsk_scroll_${index + 1}`, title: `验收任务 ${index + 1}`,
    })))
    else await mockList(page, '/admin/customers', Array.from({ length: 20 }, (_, index) => ({
      ...customer, id: `cus_scroll_${index + 1}`, displayName: `验收客户 ${index + 1}`, email: `customer${index + 1}@example.test`,
    })))
    await page.goto(path)
    const last = portal === 'client'
      ? page.getByRole('link', { name: '验收任务 10', exact: true })
      : page.getByText('验收客户 20', { exact: true })
    await expect(last).toBeVisible()
    const workspace = portal === 'client' ? page.getByRole('region', { name: '任务列表', exact: true }) : content(page)
    const header = await page.locator('.workspace-header').boundingBox()
    expect(header).not.toBeNull()
    expect(await verticalOwners(page)).toEqual([portal === 'client' ? 'task-results' : 'workspace'])
    await workspace.focus()
    await page.keyboard.press('PageDown')
    await expect.poll(() => workspace.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    await page.keyboard.press('Control+End')
    await expect.poll(() => workspace.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
    await expect(last).toBeInViewport()
    await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeInViewport()
    await page.keyboard.press('Control+Home')
    await expect.poll(() => workspace.evaluate(element => element.scrollTop)).toBe(0)
    await workspace.hover()
    await page.mouse.wheel(0, 10000)
    await expect.poll(() => workspace.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
    await expect(last).toBeInViewport()
    await expectHeaderUnmoved(page, header!)
    await expectDocumentContained(page)
  })
}

test('global scroll: narrow administration tables keep horizontal scrolling local and keyboard accessible', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/admin/customers')
    const table = page.getByRole('region', { name: '表格内容', exact: true })
    const action = table.getByRole('button', { name: '查看 林默', exact: true })
    await expect(action).toBeVisible()
    expect(await table.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(1)
    const header = await page.locator('.workspace-header').boundingBox()
    await table.focus()
    const keyboardScrollEnd = table.evaluate(element => new Promise<void>(resolve => {
      element.addEventListener('scrollend', () => resolve(), { once: true })
    }))
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => table.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
    // Finish the browser's native key-scroll animation before starting a wheel
    // gesture; otherwise that animation can overwrite the wheel's final offset.
    await keyboardScrollEnd
    const box = await table.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + 20, box!.y + box!.height / 2)
    await page.mouse.wheel(10000, 0)
    await expect.poll(() => table.evaluate(element => element.scrollWidth - element.clientWidth - element.scrollLeft)).toBeLessThanOrEqual(1)
    await expectInside(action, table)
    await expectDocumentContained(page)
    expect(await verticalOwners(page)).toEqual([])
    await expectHeaderUnmoved(page, header!)
  }
})

test('global scroll: a long management dialog scrolls its form without scrolling the workspace', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await mockApi(page, { portal: 'admin' })
  await page.route('**/api/v1/admin/carriers', route => route.fulfill({ json: { carriers: [], models: [] } }))
  await page.route('**/api/v1/admin/settings', route => route.fulfill({ json: {
    storageProvider: 'minio', minioEndpoint: 'https://storage.example.test', minioBucket: 'test-media',
    minioPublicBase: '', minioUseSsl: true, minioAccessKeyConfigured: true, minioSecretKeyConfigured: true,
  } }))
  await page.goto('/admin/suppliers')
  await page.getByRole('button', { name: '平台配置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '平台生成配置', exact: true })
  await dialog.getByRole('tab', { name: '交付存储', exact: true }).click()
  await expect(dialog.getByLabel('MinIO 服务地址', { exact: true })).toBeVisible()
  const workspaceTop = await content(page).evaluate(element => element.scrollTop)
  const header = await page.locator('.workspace-header').boundingBox()
  expect(await dialog.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(1)
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  const nestedOwners = await dialog.locator('*').evaluateAll(elements => elements.filter(element => {
    const box = element.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)
      && element.scrollHeight > element.clientHeight + 1
  }).length)
  expect(nestedOwners).toBe(0)
  await dialog.hover()
  await page.mouse.wheel(0, 10000)
  await expect.poll(() => dialog.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
  await expectInside(dialog.getByRole('button', { name: '保存存储配置', exact: true }), dialog)
  expect(await content(page).evaluate(element => element.scrollTop)).toBe(workspaceTop)
  await expectHeaderUnmoved(page, header!)
  await expectDocumentContained(page)
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
})

// Read the rendered scrollbar pseudo-elements rather than accepting a screenshot
// made with Chromium's default headless --hide-scrollbars flag as proof.
async function scrollbarState(surface: Locator) {
  return surface.evaluate(element => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')!
    const alpha = (color: string) => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      return context.getImageData(0, 0, 1, 1).data[3]
    }
    const box = element.getBoundingClientRect()
    return {
      thumb: alpha(getComputedStyle(element, '::-webkit-scrollbar-thumb').backgroundColor),
      track: alpha(getComputedStyle(element, '::-webkit-scrollbar-track').backgroundColor),
      standard: getComputedStyle(element).scrollbarColor,
      x: box.x, width: box.width, clientWidth: element.clientWidth,
      fineHover: matchMedia('(hover: hover)').matches,
    }
  })
}

test('global scroll: idle, hover and keyboard focus change only the scrollbar thumb, without a layout shift', async ({ page }) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 560 })
  await mockApi(page, { portal: 'client' })
  await mockList(page, '/client/tasks', Array.from({ length: 10 }, (_, index) => ({ ...fixtureTask, id: `tsk_chrome_${index}`, title: `滚动条验收 ${index}` })))
  await page.goto('/app/tasks')
  await expect(page.getByRole('link', { name: '滚动条验收 9', exact: true })).toBeVisible()
  const workspace = page.getByRole('region', { name: '任务列表', exact: true })
  await page.getByRole('button', { name: '切换深色模式', exact: true }).focus()
  await page.mouse.move(10, 10)
  const idle = await scrollbarState(workspace)
  expect(idle.track).toBe(0)
  if (idle.fineHover) expect(idle.thumb).toBe(0)
  else expect(idle.thumb).toBeGreaterThan(0)
  await workspace.hover()
  await expect.poll(async () => (await scrollbarState(workspace)).thumb).toBeGreaterThan(0)
  const hovered = await scrollbarState(workspace)
  expect(hovered.track).toBe(0)
  await workspace.focus()
  await page.mouse.move(10, 10)
  const focused = await scrollbarState(workspace)
  expect(focused.thumb).toBeGreaterThan(0)
  expect(focused.track).toBe(0)
  if (idle.fineHover) expect(focused.standard).not.toBe(idle.standard)
  for (const state of [hovered, focused]) {
    expect(state.x).toBe(idle.x)
    expect(state.width).toBe(idle.width)
    expect(state.clientWidth).toBe(idle.clientWidth)
  }
  await page.keyboard.press('PageDown')
  await expect.poll(() => workspace.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await expectDocumentContained(page)
})

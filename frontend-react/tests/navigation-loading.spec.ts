import { expect, test, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

async function openNavigation(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) < 768)
    await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
}

test('a cold login keeps its requested destination while the wallet chunk is delayed', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  let requested = false
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/assets\/wallet-[^/]+\.js(?:\?.*)?$/, async route => {
    requested = true
    await ready
    await route.continue()
  })
  const destinations: string[] = []
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) destinations.push(new URL(frame.url()).pathname)
  })
  try {
    await page.goto('/auth/login?redirect=/app/wallet')
    await page.getByLabel('邮箱', { exact: true }).fill(fixtureUser.email)
    await page.getByLabel('密码', { exact: true }).fill('Fixture123!')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => requested).toBe(true)
    await expect(page.getByRole('status', { name: '正在加载页面', exact: true })).toBeVisible()
    await expect(page).toHaveURL(url => url.pathname === '/app/wallet')
    expect(destinations).not.toContain('/app/create')
    release()
    await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
    await expect(page).toHaveURL(url => url.pathname === '/app/wallet')
    expect(destinations).not.toContain('/app/create')
  } finally {
    release()
  }
})

for (const target of [
  { portal: 'client', start: '/app/create', startTitle: '视频创作', title: '钱包', chunk: /\/assets\/wallet-[^/]+\.js(?:\?.*)?$/ },
  { portal: 'admin', start: '/admin/suppliers', startTitle: '供应商', title: '客户', chunk: /\/assets\/CustomersPage-[^/]+\.js(?:\?.*)?$/ },
] as const) {
  test(`${target.portal} first navigation keeps the shell while the new page chunk is delayed`, async ({ page }) => {
    await mockApi(page, { portal: target.portal })
    let requested = false
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    await page.route(target.chunk, async route => {
      requested = true
      await ready
      await route.continue()
    })
    let documents = 0
    page.on('request', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents += 1
    })
    try {
      await page.goto(target.start)
      await expect(page.getByRole('heading', { name: target.startTitle, exact: true })).toBeVisible()
      await page.evaluate(() => Reflect.set(window, 'navigationShell', document.querySelector('.workspace-shell')))
      await openNavigation(page)
      await page.locator('[data-sidebar="content"]').getByRole('link', { name: target.title, exact: true }).click()
      await expect.poll(() => requested).toBe(true)
      await expect(page.getByRole('status', { name: '正在加载页面', exact: true })).toBeVisible()
      await expect(page.locator('.workspace-shell')).toBeVisible()
      await expect(page.locator('.workspace-header')).toBeVisible()
      expect(await page.evaluate(() => Reflect.get(window, 'navigationShell') === document.querySelector('.workspace-shell'))).toBe(true)
      expect(documents).toBe(1)
      release()
      await expect(page.getByRole('heading', { name: target.title, exact: true })).toBeVisible()
      expect(await page.evaluate(() => Reflect.get(window, 'navigationShell') === document.querySelector('.workspace-shell'))).toBe(true)
      expect(documents).toBe(1)
    } finally {
      release()
    }
  })
}

test('a slow page API does not hide the workspace or reload its document', async ({ page }) => {
  await mockApi(page)
  let requested = false
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/client/wallet/transactions**', async route => {
    requested = true
    await ready
    await route.fallback()
  })
  try {
    await page.goto('/app/create')
    await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible()
    await page.evaluate(() => Reflect.set(window, 'navigationShell', document.querySelector('.workspace-shell')))
    await openNavigation(page)
    await page.locator('[data-sidebar="content"]').getByRole('link', { name: '钱包', exact: true }).click()
    await expect.poll(() => requested).toBe(true)
    await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
    await expect(page.locator('.workspace-header')).toBeVisible()
    expect(await page.evaluate(() => Reflect.get(window, 'navigationShell') === document.querySelector('.workspace-shell'))).toBe(true)
    release()
    await expect(page.getByText('海边的一镜', { exact: true })).toBeVisible()
    await page.getByRole('link', { name: '继续创作', exact: true }).click()
    await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible()
    expect(await page.evaluate(() => Reflect.get(window, 'navigationShell') === document.querySelector('.workspace-shell'))).toBe(true)
  } finally {
    release()
  }
})

test('desktop sidebar size persists across reloads while phone navigation remains a sheet', async ({ page }) => {
  await mockApi(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.goto('/app/wallet')
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  const rail = page.locator('[data-slot="sidebar"]')
  await expect.poll(() => rail.evaluate(element => element.getBoundingClientRect().width)).toBe(240)
  await expect(page.locator('.workspace-header')).toHaveCSS('height', '56px')
  await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  await expect.poll(() => rail.evaluate(element => element.getBoundingClientRect().width)).toBe(64)
  expect(await page.evaluate(() => localStorage.getItem('s2v-sidebar-open'))).toBe('false')
  await page.reload()
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  await expect.poll(() => rail.evaluate(element => element.getBoundingClientRect().width)).toBe(64)
  await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  await expect.poll(() => rail.evaluate(element => element.getBoundingClientRect().width)).toBe(240)
  await page.reload()
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  await expect.poll(() => rail.evaluate(element => element.getBoundingClientRect().width)).toBe(240)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('s2v-sidebar-open'))).toBe('true')
})

import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

async function setup(page: Page) {
  await mockApi(page, { admin: false })
  await page.route('**/api/v1/client/trash**', route => route.fulfill({ json: route.request().url().includes('/settings')
    ? { retentionDays: 30, minRetentionDays: 1, maxRetentionDays: 365 }
    : { items: [], total: 0, page: 1, pageSize: 20 } }))
  const writes: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/v1/client/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + new URL(request.url()).pathname)
  })
  return writes
}

async function navigation(page: Page) {
  const menu = page.locator('[data-sidebar="content"]')
  if ((page.viewportSize()?.width ?? 1440) < 768 && !(await menu.isVisible())) {
    await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
    await expect(menu).toBeVisible()
    await expect.poll(() => menu.evaluate(element => element.getBoundingClientRect().left)).toBeGreaterThanOrEqual(0)
  }
  return menu
}

test('trash is an independent client navigation destination with no duplicate asset toolbar link or document reload', async ({ page }, info) => {
  const writes = await setup(page)
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  let documents = 0
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++ })
  await page.goto('/app/assets')
  await expect(page.getByRole('heading', { name: '资产', exact: true })).toBeVisible()
  const content = page.getByRole('region', { name: '页面内容', exact: true })
  await expect(content.getByRole('link', { name: '回收站', exact: true })).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'trashNavigationShell', document.querySelector('.workspace-shell')))
  const menu = await navigation(page)
  await expect(menu.getByRole('link')).toHaveText(['创作', '任务', '资产', '回收站', '钱包'])
  for (const name of ['回收站', '钱包']) {
    const box = await menu.getByRole('link', { name, exact: true }).boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  }
  await menu.getByRole('link', { name: '回收站', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/trash$/)
  await expect(page.getByRole('heading', { name: '回收站', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '回收站为空', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '返回资产', exact: true })).toHaveCount(0)
  await expect(page.locator('.workspace-context [aria-current="page"]')).toHaveText('回收站')
  expect(await page.evaluate(() => Reflect.get(window, 'trashNavigationShell') === document.querySelector('.workspace-shell'))).toBe(true)
  expect(documents).toBe(1)
  if (info.project.name === 'mobile') await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true, includeHidden: true })).toHaveCount(0)
  const currentMenu = await navigation(page)
  await expect(currentMenu.locator('a[data-active="true"]')).toHaveCount(1)
  await expect(currentMenu.getByRole('link', { name: '回收站', exact: true })).toHaveAttribute('data-active', 'true')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(writes).toEqual([])
})

test('collapsed desktop navigation exposes the trash icon and tooltip and retains collapse after reload', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'Desktop collapse uses an icon rail; phones use the navigation sheet')
  const writes = await setup(page)
  await page.goto('/app/assets')
  await expect(page.getByRole('heading', { name: '资产', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  const rail = page.locator('[data-slot="sidebar"]')
  await expect.poll(async () => (await rail.boundingBox())!.width).toBe(64)
  const link = page.locator('[data-sidebar="content"]').getByRole('link', { name: '回收站', exact: true })
  await link.hover()
  await expect(page.getByRole('tooltip', { name: '回收站', exact: true })).toBeVisible()
  await expect(link.locator('svg')).toBeVisible()
  await link.click()
  await expect(page.getByRole('heading', { name: '回收站', exact: true })).toBeVisible()
  await expect(link).toHaveAttribute('data-active', 'true')
  await page.reload()
  await expect(page.getByRole('heading', { name: '回收站', exact: true })).toBeVisible()
  await expect.poll(async () => (await rail.boundingBox())!.width).toBe(64)
  await expect(link).toHaveAttribute('data-active', 'true')
  expect(writes).toEqual([])
})

test('opening trash from creation saves the prompt before same-document navigation', async ({ page }) => {
  const writes = await setup(page)
  await page.goto('/app/create')
  const prompt = '切换回收站后保留尚未提交的创作提示词'
  const input = page.getByRole('textbox', { name: '画面描述', exact: true })
  await expect(input).toBeEditable()
  await input.fill(prompt)
  await page.evaluate(() => Reflect.set(window, 'trashNavigationShell', document.querySelector('.workspace-shell')))
  await (await navigation(page)).getByRole('link', { name: '回收站', exact: true }).click()
  await expect(page.getByRole('heading', { name: '回收站', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'trashNavigationShell') === document.querySelector('.workspace-shell'))).toBe(true)
  await (await navigation(page)).getByRole('link', { name: '创作', exact: true }).click()
  await expect(input).toHaveValue(prompt)
  await page.reload()
  await expect(input).toHaveValue(prompt)
  expect(writes).toEqual([])
})

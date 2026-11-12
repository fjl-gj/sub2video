import { expect, test, type Page } from '@playwright/test'
import type { AdminCustomer, AdminPage } from '../src/features/admin/contracts'
import { mockApi } from './fixtures'

const customers = (prefix: string, offset = 0): AdminCustomer[] => Array.from({ length: 20 }, (_, index) => ({
  id: `customer_${prefix}_${offset + index + 1}`,
  displayName: `${prefix}客户${String(offset + index + 1).padStart(2, '0')}`,
  email: `customer${offset + index + 1}@example.test`,
  role: 'user', status: 'active', balance: 25, taskCount: index, createdAt: '2026-11-10T02:00:00Z',
}))
const first = customers('分页')
const second = customers('分页', 20)
const searched = customers('搜索')
const list = (items: AdminCustomer[], page = 1, total = 40): AdminPage<AdminCustomer> => ({ items, page, total, pageSize: 20 })

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

async function geometry(page: Page) {
  return page.locator('.admin-panel').evaluate(element => ({
    y: element.getBoundingClientRect().y,
    height: element.getBoundingClientRect().height,
    rows: element.querySelectorAll('tbody tr').length,
    scroll: document.querySelector('.workspace-scroll')!.scrollTop,
    timeOrigin: performance.timeOrigin,
  }))
}

for (const change of ['pagination', 'search'] as const) {
  test(`delayed customer ${change} retains table geometry and disables retained records`, async ({ page }, testInfo) => {
    await mockApi(page, { portal: 'admin' })
    const response = gate()
    let requested = false
    const writes: string[] = []
    page.on('request', request => { if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/v1/')) writes.push(request.url()) })
    await page.route('**/api/v1/admin/customers?*', async route => {
      const query = new URL(route.request().url()).searchParams
      if (change === 'pagination' ? query.get('page') === '2' : query.get('keyword') === '搜索') {
        requested = true
        await response.ready
        return route.fulfill({ json: change === 'pagination' ? list(second, 2) : list(searched, 1, 20) })
      }
      return route.fulfill({ json: list(first) })
    })
    try {
      await page.goto('/admin/customers')
      await expect(page.locator('tbody tr')).toHaveCount(20)
      await page.evaluate(() => document.fonts.ready)
      const trigger = change === 'pagination' ? page.getByRole('button', { name: '下一页', exact: true }) : page.getByRole('button', { name: '搜索客户', exact: true })
      if (change === 'search') await page.getByRole('textbox', { name: '搜索客户', exact: true }).fill('搜索')
      await trigger.scrollIntoViewIfNeeded()
      const before = await geometry(page)
      await page.evaluate(() => Reflect.set(window, 'stableCustomerRow', document.querySelector('tbody tr')))
      await trigger.click()
      await expect.poll(() => requested).toBe(true)
      const during = await geometry(page)
      await testInfo.attach(`customer-${change}-pending-geometry`, { body: JSON.stringify({ before, during }), contentType: 'application/json' })
      expect(during.height, JSON.stringify({ before, during })).toBeCloseTo(before.height, 0)
      expect(during.y).toBeCloseTo(before.y, 0)
      expect(during.scroll).toBeCloseTo(before.scroll, 0)
      expect(during.timeOrigin).toBe(before.timeOrigin)
      expect(during.rows).toBe(20)
      expect(await page.evaluate(() => Reflect.get(window, 'stableCustomerRow') === document.querySelector('tbody tr'))).toBe(true)
      const results = page.getByRole('region', { name: '管理端客户列表', exact: true })
      await expect(results).toHaveAttribute('aria-busy', 'true')
      expect(await page.locator('tbody').evaluate(element => !!element.closest('[inert]'))).toBe(true)
      await expect(page.getByRole('button', { name: '上一页', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeDisabled()
      await expect(page.getByText('第 1 / 2 页', { exact: true })).toBeVisible()
      if (testInfo.project.name === 'desktop' && change === 'pagination') {
        const action = await page.locator('tbody button').last().boundingBox()
        if (!action) throw new Error('Retained customer action has no bounds')
        await page.mouse.click(action.x + action.width / 2, action.y + action.height / 2)
        await expect(page.getByRole('dialog')).not.toBeVisible()
      }
      response.release()
      await expect(results).toHaveAttribute('aria-busy', 'false')
      await expect(page.locator('tbody tr').first()).toContainText(change === 'pagination' ? '分页客户21' : '搜索客户01')
      expect(await page.locator('tbody').evaluate(element => !!element.closest('[inert]'))).toBe(false)
      await expect(page.getByText(change === 'pagination' ? '第 2 / 2 页' : '第 1 / 1 页', { exact: true })).toBeVisible()
      expect(writes).toEqual([])
    } finally {
      response.release()
    }
  })
}

test('failed customer page loading stays explicit and retry keeps the selected page', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  let attempts = 0
  await page.route('**/api/v1/admin/customers?*', async route => {
    if (new URL(route.request().url()).searchParams.get('page') !== '2') return route.fulfill({ json: list(first) })
    attempts += 1
    if (attempts === 1) return route.fulfill({ status: 503, json: { message: '客户列表暂时不可用' } })
    return route.fulfill({ json: list(second, 2) })
  })
  await page.goto('/admin/customers')
  await expect(page.locator('tbody tr')).toHaveCount(20)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(page.getByText('客户列表暂时不可用', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '下一页', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByText('客户列表暂时不可用', { exact: true })).toHaveCount(0)
  await expect(page.locator('tbody tr').first()).toContainText('分页客户21')
  await expect(page.getByText('第 2 / 2 页', { exact: true })).toBeVisible()
  expect(attempts).toBe(2)
})

import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

function transaction(id: number) {
  return {
    id: `txn_wallet_scroll_${id}`,
    type: `流水 ${id}`,
    desc: `视频创作任务 ${id}`,
    amount: -0.15,
    time: '11-11 12:00',
  }
}

async function mockLedger(page: Page, total: number) {
  await mockApi(page)
  await page.route('**/api/v1/client/wallet/transactions?*', route => {
    const number = Number(new URL(route.request().url()).searchParams.get('page') || 1)
    const start = (number - 1) * 10 + 1
    const end = Math.min(number * 10, total)
    const items = Array.from({ length: Math.max(0, end - start + 1) }, (_, index) => transaction(start + index))
    return route.fulfill({ json: { items, total, page: number, pageSize: 10 } })
  })
}

async function expectDocumentContained(page: Page) {
  const layout = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    top: scrollY,
    workspaceWidth: document.querySelector('.workspace-scroll')!.clientWidth,
    workspaceScrollWidth: document.querySelector('.workspace-scroll')!.scrollWidth,
  }))
  expect(layout.width).toBeLessThanOrEqual(layout.viewportWidth + 1)
  expect(layout.height).toBeLessThanOrEqual(layout.viewportHeight + 1)
  expect(layout.top).toBe(0)
  expect(layout.workspaceScrollWidth).toBeLessThanOrEqual(layout.workspaceWidth + 1)
}

async function expectVisibleInViewport(control: Locator, hitTest = false) {
  await expect(control).toBeVisible()
  const reachable = await control.evaluate((element, checkHit) => {
    const box = element.getBoundingClientRect()
    const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return box.left >= -1 && box.top >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1 &&
      (!checkHit || !!target && (target === element || element.contains(target)))
  }, hitTest)
  expect(reachable).toBe(true)
}

async function verticalOwners(page: Page) {
  return page.locator('body').evaluate(body => [...body.querySelectorAll<HTMLElement>('*')]
    .filter(element => element.checkVisibility() && ['auto', 'scroll'].includes(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1)
    .map(element => element.classList.contains('workspace-scroll') ? 'workspace' : element.className))
}

test('five wallet entries fit ordinary desktop viewports without an unnecessary scrollbar', async ({ page }) => {
  await mockLedger(page, 5)
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(viewport)
    await page.goto('/app/wallet')
    await expect(page.getByText('流水 5', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
    await page.evaluate(() => document.fonts.ready)
    const scroll = page.locator('.workspace-scroll')
    expect(await scroll.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1)
    expect(await verticalOwners(page)).toEqual([])
    await expectVisibleInViewport(page.getByText('流水 5', { exact: true }))
    await expectVisibleInViewport(page.getByRole('button', { name: '下一页', exact: true }))
    await expectDocumentContained(page)
    await scroll.hover()
    await page.mouse.wheel(0, 1000)
    expect(await scroll.evaluate(element => element.scrollTop)).toBe(0)
  }
})

test('a long wallet ledger remains reachable through one content scroll area', async ({ page }) => {
  await mockLedger(page, 11)
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 560 })
  await page.goto('/app/wallet')
  await expect(page.getByText('流水 10', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
  await page.evaluate(() => document.fonts.ready)
  const header = page.locator('.workspace-header')
  const before = await header.boundingBox()
  expect(before).not.toBeNull()
  expect(await verticalOwners(page)).toEqual(['workspace'])
  const scroll = page.locator('.workspace-scroll')
  await scroll.hover()
  await page.mouse.wheel(0, 10000)
  await expect.poll(() => scroll.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThanOrEqual(1)
  await expectVisibleInViewport(page.getByText('流水 10', { exact: true }))
  const next = page.getByRole('button', { name: '下一页', exact: true })
  await expectVisibleInViewport(next, true)
  await next.click()
  await expect(page.getByText('流水 11', { exact: true })).toBeVisible()
  await expect(next).toBeDisabled()
  await expectVisibleInViewport(page.getByText('流水 11', { exact: true }))
  const after = await header.boundingBox()
  expect(after!.y).toBe(before!.y)
  expect(after!.height).toBe(before!.height)
  await expectDocumentContained(page)
})

test('phone wallets keep the full balance and controls within the page while long content can scroll', async ({ page }) => {
  await mockLedger(page, 5)
  await page.route('**/api/v1/client/wallet', route => route.fulfill({ json: { balance: 123456789.12 } }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/app/wallet')
  await expect(page.getByText('流水 5', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
  await page.evaluate(() => document.fonts.ready)
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const scroll = page.locator('.workspace-scroll')
    await scroll.evaluate(element => element.scrollTo({ top: 0, left: 0 }))
    const balance = page.locator('.wallet-amount')
    await expect(balance).toContainText('123,456,789.12')
    expect(await balance.evaluate(element => {
      const card = element.closest('.wallet-balance')!.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(element)
      return element.scrollWidth <= element.clientWidth + 1 && [...range.getClientRects()].every(box =>
        box.left >= card.left - 1 && box.right <= card.right + 1 && box.top >= card.top - 1 && box.bottom <= card.bottom + 1)
    })).toBe(true)
    for (const control of [page.getByLabel('兑换码', { exact: true }), page.getByRole('button', { name: '确认兑换', exact: true })]) {
      await expect(control).toHaveCSS('height', '44px')
      const box = await control.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width)
    }
    expect((await verticalOwners(page)).every(owner => owner === 'workspace')).toBe(true)
    await scroll.hover()
    await page.mouse.wheel(0, 10000)
    await expect.poll(() => scroll.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThanOrEqual(1)
    await expectVisibleInViewport(page.getByText('流水 5', { exact: true }))
    await expectVisibleInViewport(page.getByRole('button', { name: '下一页', exact: true }))
    await expectDocumentContained(page)
  }
})

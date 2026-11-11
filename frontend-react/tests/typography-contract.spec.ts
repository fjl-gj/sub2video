import { expect, test } from '@playwright/test'
import { mockApi } from './fixtures'

for (const [portal, paths] of [
  ['client', ['/app/create', '/app/tasks', '/app/assets', '/app/wallet']],
  ['admin', ['/admin/suppliers', '/admin/customers', '/admin/tasks']],
] as const) {
test(`the six-size type scale and default Geist remain consistent in ${portal}`, async ({ page }) => {
  const fontRequests: string[] = []
  page.on('request', request => {
    if (request.resourceType() === 'font') fontRequests.push(request.url())
  })
  await mockApi(page, { portal })
  for (const path of paths) {
    await page.goto(path)
    await expect(page.locator('h1')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await expect(page.locator('body')).toHaveCSS('font-size', '14px')
    await expect(page.locator('body')).toHaveCSS('line-height', '21px')
    await expect(page.locator('h1')).toHaveCSS('font-size', '20px')
    await expect(page.locator('h1')).toHaveCSS('font-weight', '600')
    expect(await page.locator('body').evaluate(element => getComputedStyle(element).fontFamily.split(',')[0].replace(/["']/g, '').trim())).toBe('Geist')
    const offScale = await page.locator('body').evaluate(body => {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      const unexpected: { text: string; size: string; weight: string }[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement
        if (!node.textContent?.trim() || !element || element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || ['SCRIPT', 'STYLE', 'OPTION'].includes(element.tagName) || !element.checkVisibility()) continue
        const style = getComputedStyle(element)
        if (![12, 14, 16, 20, 24, 30].includes(parseFloat(style.fontSize)) || !['400', '500', '600'].includes(style.fontWeight)) {
          unexpected.push({ text: node.textContent.trim().slice(0, 50), size: style.fontSize, weight: style.fontWeight })
        }
      }
      return unexpected
    })
    expect(offScale, `Off-scale visible text at ${path}`).toEqual([])
    const table = page.locator('table').first()
    if (await table.count()) {
      expect(await table.evaluate(element => getComputedStyle(element).fontVariantNumeric)).toContain('tabular-nums')
    }
  }
  expect(fontRequests.some(url => url.includes('/fonts/geist-'))).toBe(true)
  expect(fontRequests.every(url => new URL(url).origin === new URL(page.url()).origin)).toBe(true)
  expect(fontRequests.some(url => /noto-sans|source-han/.test(url))).toBe(false)
})
}

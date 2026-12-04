import { expect, test } from '@playwright/test'
import { mockApi } from './fixtures'

test('wallet recovers a lost redemption response without presenting a second credit', async ({ page }) => {
  await mockApi(page)
  let balance = 20
  let attempts = 0
  let walletReads = 0
  let ledgerReads = 0
  await page.route('**/api/v1/client/wallet**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/redeem')) {
      expect(route.request().postDataJSON()).toEqual({ code: 'REPLAY-CREDIT' })
      attempts++
      if (attempts === 1) {
        balance += 12.5
        await route.abort('failed')
        return
      }
      await route.fulfill({ json: { credited: 12.5, ledgerId: 'ledger-original', alreadyRedeemed: true, wallet: { balance } } })
    } else if (path.endsWith('/transactions')) {
      ledgerReads++
      const items = attempts ? [{ id: 'ledger-original', type: '兑换到账', amount: 12.5, desc: '已领取的体验余额', time: '12-01 12:00' }] : []
      await route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 10 } })
    } else {
      walletReads++
      await route.fulfill({ json: { balance } })
    }
  })
  await page.goto('/app/wallet')
  await expect(page.getByLabel('可用余额')).toHaveText('¥20.00')
  await expect(page.getByRole('heading', { name: '还没有收支记录' })).toBeVisible()
  await page.getByLabel('兑换码', { exact: true }).fill('REPLAY-CREDIT')
  await page.getByRole('button', { name: '确认兑换', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByLabel('兑换码', { exact: true })).toHaveValue('REPLAY-CREDIT')
  const readsBeforeReplay = { wallet: walletReads, ledger: ledgerReads }
  await page.getByRole('button', { name: '确认兑换', exact: true }).click()
  await expect(page.getByText('已领取过，本次未重复入账', { exact: true })).toBeVisible()
  await expect(page.getByText('已兑换 ¥12.50', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('可用余额')).toHaveText('¥32.50')
  await expect(page.getByRole('link', { name: /余额/ })).toContainText('32.50')
  await expect(page.getByText('已领取的体验余额', { exact: true })).toBeVisible()
  await expect(page.getByLabel('兑换码', { exact: true })).toBeEmpty()
  await expect.poll(() => walletReads).toBeGreaterThan(readsBeforeReplay.wallet)
  await expect.poll(() => ledgerReads).toBeGreaterThan(readsBeforeReplay.ledger)
  expect(attempts).toBe(2)
  expect(balance).toBe(32.5)
})

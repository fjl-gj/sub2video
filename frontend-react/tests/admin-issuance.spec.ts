import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import { issuanceServer, issueRawCode, pendingRecords } from './admin-issuance-fixture'

async function openIssue(page: Page) {
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  return page.getByRole('dialog', { name: '发放钱包兑换码', exact: true })
}
async function submitIssue(page: Page) {
  const dialog = await openIssue(page)
  await dialog.getByRole('checkbox', { name: '我已确认兑换金额、使用次数与转交对象', exact: true }).check()
  await dialog.getByRole('button', { name: '确认发放兑换码', exact: true }).click()
  return dialog
}

test('saved confirmation failures retain the raw code and require a successful exact reread', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); await server.attach(page)
  const dialog = await submitIssue(page)
  await expect(dialog.getByLabel('新发放的兑换码')).toHaveValue(issueRawCode)
  expect(await pendingRecords(page)).toHaveLength(1)
  expect(JSON.stringify(await pendingRecords(page))).not.toContain(issueRawCode)
  server.resolveFailure = 409
  await dialog.getByRole('button', { name: '已保存，关闭', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('处理结果暂未确认')
  await expect(dialog.getByLabel('新发放的兑换码')).toHaveValue(issueRawCode)
  await expect(dialog.getByRole('button', { name: '已保存，关闭', exact: true })).toBeDisabled()
  server.readFailure = 503
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await expect(dialog.getByRole('alert')).toContainText('发放记录暂不可读')
  await expect(dialog.getByRole('button', { name: '已保存，关闭', exact: true })).toBeDisabled()
  server.readFailure = 0; server.malformedRead = true
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await expect(dialog.getByRole('alert')).toContainText('回执不完整')
  server.malformedRead = false; server.resolveFailure = 0
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await dialog.getByRole('button', { name: '已保存，关闭', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(server.resolutions.map(row => row.requestId)).toEqual([server.writes[0].requestId, server.writes[0].requestId])
  expect(await pendingRecords(page)).toEqual([])
})

test('new login and another browser recover server pending without exposing its raw code', async ({ page, browser, baseURL }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); await server.attach(page)
  let dialog = await submitIssue(page)
  await expect(dialog.getByLabel('新发放的兑换码')).toHaveValue(issueRawCode)
  // Simulate reopening with a new management login: no guard under this key.
  await page.evaluate(() => {
    const key = 's2v_admin_auth_session'
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), id: 'new-login' }))
  })
  await page.reload()
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '发放钱包兑换码', exact: true })
  await expect(dialog.getByText('****-ABCD', { exact: true })).toBeVisible()
  await expect(dialog.getByLabel('新发放的兑换码')).toHaveCount(0)
  const device = await browser.newContext({ baseURL })
  try {
    const other = await device.newPage(); await mockApi(other, { portal: 'admin' }); await server.attach(other)
    const second = await openIssue(other)
    await expect(second.getByText('****-ABCD', { exact: true })).toBeVisible()
    await expect(second.getByRole('button', { name: '确认发放兑换码', exact: true })).toHaveCount(0)
    await second.getByRole('checkbox').check()
    await second.getByRole('button', { name: '停止本次发放', exact: true }).click()
    await expect(second).toContainText('本次发放已停止')
    expect(server.resolutions[0].requestId).toBe(server.writes[0].requestId)
  } finally { await device.close() }
})

test('cancel failure and malformed resolution never unlock another issuance', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); server.issueMode = 'lost'; await server.attach(page)
  const dialog = await submitIssue(page)
  await expect(dialog).toContainText('发放结果待核对')
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  server.resolveFailure = 503
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '停止本次发放', exact: true }).click()
  await expect(dialog.getByRole('alert').last()).toContainText('处理结果暂未确认')
  expect(await pendingRecords(page)).toHaveLength(1)
  await expect(dialog.getByRole('button', { name: '停止本次发放', exact: true })).toBeDisabled()
  server.resolveFailure = 0; server.malformedResolve = true
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '停止本次发放', exact: true }).click()
  await expect(dialog.getByRole('alert').last()).toContainText('回执不完整')
  await expect(dialog.getByRole('button', { name: '确认发放兑换码', exact: true })).toHaveCount(0)
  expect(server.writes).toHaveLength(1)
})

test('a lost cancellation response is recovered by its exact request and clears only after confirmed state', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); server.issueMode = 'lost'; await server.attach(page)
  const dialog = await submitIssue(page)
  await expect(dialog).toContainText('发放结果待核对')
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  server.loseResolve = true
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '停止本次发放', exact: true }).click()
  await expect(dialog.getByRole('alert').last()).toContainText('无法连接服务')
  expect(await pendingRecords(page)).toHaveLength(1)
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await expect(dialog).toContainText('本次发放已停止')
  expect(await pendingRecords(page)).toEqual([])
  expect(server.resolutions).toHaveLength(1)
})

test('an issuance delayed before acceptance is cancelled by exact identity before a new issue', async ({ page, context }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); await server.attach(page)
  let release: () => void = () => undefined
  server.beforeIssue = new Promise<void>(resolve => { release = resolve })
  await submitIssue(page)
  await expect.poll(() => server.writes.length).toBe(1)
  const original = server.writes[0].requestId
  const other = await context.newPage(); await mockApi(other, { portal: 'admin' }); await server.attach(other)
  const dialog = await openIssue(other)
  await expect(dialog).toContainText('暂未查到发行记录')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '停止本次发放', exact: true }).click()
  await expect(dialog).toContainText('本次发放已停止')
  expect(server.resolutions).toEqual([{ requestId: original, expectedRevision: '0', action: 'cancel' }])
  release()
  await expect(page.getByRole('dialog')).toContainText('发放状态已变化')
  expect(server.pending).toBeNull()
  expect(server.writes).toHaveLength(1)
})

test('a competing device receipt replaces the rejected local attempt and stays blocked for reconciliation', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); await server.attach(page)
  const dialog = await openIssue(page)
  await dialog.getByRole('checkbox').check()
  server.seed('device-b-request', { amount: 3, maxUses: 2, label: '另一设备发放', expiresAt: '2027-01-01T02:00:00Z' })
  await dialog.getByRole('button', { name: '确认发放兑换码', exact: true }).click()
  await expect(dialog).toContainText('发放状态已变化')
  const rejected = server.writes[0].requestId
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await expect(dialog).toContainText('另一设备发放')
  expect(server.reads).toContain(rejected)
  expect(server.reads.at(-1)).toBe('device-b-request')
  expect(await pendingRecords(page)).toEqual([expect.objectContaining({ id: 'device-b-request' })])
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '停止本次发放', exact: true }).click()
  await expect(dialog).toContainText('本次发放已停止')
  expect(server.resolutions[0].requestId).toBe('device-b-request')
  expect(server.writes).toHaveLength(1)
})

test('masked replay never invents a raw code or automatically issues a replacement', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); server.issueMode = 'repeat'; await server.attach(page)
  const dialog = await submitIssue(page)
  await expect(dialog).toContainText('完整兑换码无法再次显示')
  await expect(dialog.getByLabel('新发放的兑换码')).toHaveCount(0)
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await expect(dialog.getByText('****-ABCD', { exact: true })).toBeVisible()
  expect(server.writes).toHaveLength(1)
  expect(await pendingRecords(page)).toHaveLength(1)
})

test('changing account while the local reservation awaits completion sends no request with the new account', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
      ...descriptor,
      set(handler: ((event: Event) => void) | null) {
        const transaction = this as IDBTransaction
        descriptor.set!.call(transaction, function (event: Event) {
          if (transaction.db.name === 's2v-admin-redeem-issue-guard' && transaction.mode === 'readwrite') {
            Object.defineProperty(window, 'releaseIssueReservation', { configurable: true, value: () => handler?.call(transaction, event) })
          } else handler?.call(transaction, event)
        })
      },
    })
  })
  const server = issuanceServer(); await server.attach(page)
  await submitIssue(page)
  await expect.poll(() => page.evaluate(() => 'releaseIssueReservation' in window)).toBe(true)
  await page.evaluate(() => {
    const key = 's2v_admin_auth_session'
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), id: 'other-admin', accessToken: 'different-fixture-access' }))
    ;(window as unknown as { releaseIssueReservation: () => void }).releaseIssueReservation()
  })
  // A subsequent navigation drains the old component without a new-account POST.
  await page.reload()
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  await expect(page.getByRole('button', { name: '确认发放兑换码', exact: true })).toBeVisible()
  expect(server.writes).toEqual([])
  expect(await pendingRecords(page)).toHaveLength(1)
})

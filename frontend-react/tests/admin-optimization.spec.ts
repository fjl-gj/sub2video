import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'
import { issuanceServer, pendingRecords } from './admin-issuance-fixture'

const createdAt = '2026-11-10T02:00:00Z'
const recoveryTask = {
  ...fixtureTask, kind: 'video', status: '生成中', upstreamStatus: 'EXECUTION_REVIEW',
  submitUncertain: true, reviewRequired: true, supplierCode: 'autodl', createdAt, updatedAt: createdAt,
  recoveryVersion: createdAt, recoveryActions: ['continue', 'refund_accepted'],
  refundAmount: 0, orderStatus: 'paid', providerEvents: [],
}


async function openTask(page: Page) {
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '任务详情', exact: true })).toBeVisible()
}
async function openIssue(page: Page) {
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  return page.getByRole('dialog', { name: '发放钱包兑换码', exact: true })
}
async function submitIssue(page: Page) {
  const dialog = await openIssue(page)
  await dialog.getByLabel('用途备注', { exact: true }).fill('网络核对测试')
  await dialog.getByRole('checkbox', { name: '我已确认兑换金额、使用次数与转交对象', exact: true }).check()
  await dialog.getByRole('button', { name: '确认发放兑换码', exact: true }).click()
  return dialog
}
test('background task read failures preserve details and require a successful refresh before actions', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  let fail = false
  await page.route('**/api/v1/admin/tasks/tsk_1', route => fail ? route.fulfill({ status: 503, json: { message: '临时读取故障' } }) : route.fulfill({ json: recoveryTask }))
  await openTask(page)
  const dialog = page.getByRole('dialog', { name: '任务详情', exact: true })
  await expect(dialog.getByText('upstream_1', { exact: true })).toBeVisible()
  fail = true
  await dialog.getByRole('button', { name: '刷新任务详情' }).click()
  await expect(dialog.getByRole('alert')).toContainText('任务详情刷新失败')
  await expect(dialog.getByText('upstream_1', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '处理交付异常', exact: true })).toBeDisabled()
  fail = false
  await dialog.getByRole('button', { name: '刷新任务详情' }).click()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '处理交付异常', exact: true })).toBeEnabled()
})

test('recovery draft survives reconnect and failed explicit conflict reloads', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  await page.clock.install()
  let reads = 0
  let readMode: 'valid' | 'failure' | 'malformed' = 'valid'
  let version = createdAt
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/v1/admin/tasks/tsk_1', route => {
    reads += 1
    return readMode === 'failure' ? route.fulfill({ status: 503, json: { message: '暂时无法读取' } }) : route.fulfill({ json: readMode === 'malformed' ? {} : { ...recoveryTask, recoveryVersion: version } })
  })
  await page.route('**/api/v1/admin/tasks/tsk_1/reconcile', route => {
    writes.push(route.request().postDataJSON())
    return route.fulfill({ status: 409, json: { message: '任务状态已变化，请重新核对。' } })
  })
  await openTask(page)
  await page.getByRole('button', { name: '处理交付异常', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '处理交付异常', exact: true })
  const evidence = dialog.getByLabel('核对依据（10–1000 字）')
  const text = '已经核对原任务受理记录，保留本次填写的恢复依据。'
  await evidence.fill(text)
  await dialog.getByRole('checkbox').check()
  const initialReads = reads
  await page.clock.fastForward(15000)
  await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
  await page.clock.runFor(100)
  expect(reads).toBe(initialReads)
  await expect(evidence).toHaveValue(text)
  await dialog.getByRole('button', { name: '确认处理', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('任务状态已变化')
  readMode = 'failure'
  await dialog.getByRole('button', { name: '重新读取任务', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('已保留填写内容')
  await expect(evidence).toHaveValue(text)
  await expect(dialog.getByRole('button', { name: '确认处理', exact: true })).toBeDisabled()
  readMode = 'malformed'
  await dialog.getByRole('button', { name: '重新读取任务', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('回执不完整')
  await expect(evidence).toHaveValue(text)
  expect(writes).toHaveLength(1)
  readMode = 'valid'; version = '2026-11-10T02:01:00Z'
  await dialog.getByRole('button', { name: '重新读取任务', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '任务详情', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '处理交付异常', exact: true }).click()
  await evidence.fill(text)
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认处理', exact: true }).click()
  await expect.poll(() => writes.length).toBe(2)
  expect(writes.map(write => write.recoveryVersion)).toEqual([createdAt, version])
})

test('review filter uses server semantics without relabeling refunded historical failures', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const searches: string[] = []
  const historical = { ...fixtureTask, id: 'tsk_old', title: '历史超时补交付', status: '失败', reviewRequired: false }
  await page.route('**/api/v1/admin/tasks?*', route => {
    const url = new URL(route.request().url()); searches.push(url.searchParams.get('status') || '')
    const items = url.searchParams.get('status') === '待核对' ? [recoveryTask] : [recoveryTask, historical]
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 20, counts: { 全部: 2, 待核对: 1, 生成中: 1, 失败: 1 } } })
  })
  await page.goto('/admin/tasks')
  await expect(page.getByRole('row').filter({ hasText: '海边的一镜' })).toContainText('待核对')
  await expect(page.getByRole('row').filter({ hasText: '历史超时补交付' })).not.toContainText('待核对')
  await page.getByRole('combobox', { name: '任务状态' }).click()
  await page.getByRole('option', { name: '待核对', exact: true }).click()
  await expect(page.getByRole('row').filter({ hasText: '历史超时补交付' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '查看任务 tsk_1', exact: true })).toBeVisible()
  expect(searches).toContain('待核对')
})

test('unknown issuance survives close and reload until exact server cancellation', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); server.issueMode = 'lost'; await server.attach(page)
  let dialog = await submitIssue(page)
  await expect(dialog).toContainText('发放结果待核对')
  await expect(dialog.getByRole('button', { name: '停止本次发放', exact: true })).toBeDisabled()
  expect(await pendingRecords(page)).toHaveLength(1)
  await dialog.getByRole('button', { name: '稍后核对' }).click()
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  await expect(dialog.getByText('****-ABCD', { exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '发放钱包兑换码', exact: true })
  await expect(dialog).toContainText('网络核对测试')
  await expect(dialog.getByRole('button', { name: '确认发放兑换码', exact: true })).toHaveCount(0)
  server.readFailure = 503
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await expect(dialog).toContainText('发放记录暂不可读')
  await expect(dialog.getByRole('checkbox')).toBeDisabled()
  server.readFailure = 0
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '停止本次发放', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '确认发放兑换码', exact: true })).toBeDisabled()
  expect(await pendingRecords(page)).toEqual([])
  expect(server.writes).toHaveLength(1)
  expect(server.resolutions).toEqual([{ requestId: server.writes[0].requestId, expectedRevision: '1', action: 'cancel' }])
  expect(server.reads.slice(1).every(id => id === server.writes[0].requestId)).toBe(true)
})

test('simultaneous tabs reserve one issuance and persist only safe request metadata', async ({ page, context }) => {
  const other = await context.newPage()
  const server = issuanceServer(); server.issueMode = 'lost'
  let release: () => void = () => undefined
  server.beforeIssue = new Promise<void>(resolve => { release = resolve })
  for (const tab of [page, other]) {
    await mockApi(tab, { portal: 'admin' }); await server.attach(tab)
    const dialog = await openIssue(tab)
    await dialog.getByRole('checkbox', { name: '我已确认兑换金额、使用次数与转交对象', exact: true }).check()
  }
  await Promise.all([page, other].map(tab => tab.getByRole('button', { name: '确认发放兑换码', exact: true }).click()))
  await expect.poll(() => server.writes.length).toBe(1)
  const records = await pendingRecords(page)
  expect(records).toHaveLength(1)
  expect(Object.keys(records[0] as object).sort()).toEqual(['id', 'startedAt', 'terms'])
  expect(JSON.stringify(records)).not.toMatch(/accessToken|refreshToken|"code"/)
  release()
  for (const tab of [page, other]) await expect(tab.getByRole('dialog')).toContainText('发放结果待核对')
  expect(server.writes).toHaveLength(1)
})

test('browser persistence failure blocks issuing instead of sending without a guard', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await mockApi(page, { portal: 'admin' })
  await page.addInitScript(() => {
    const original = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      if (this.transaction.db.name === 's2v-admin-redeem-issue-guard') throw new DOMException('Simulated quota failure', 'QuotaExceededError')
      return original.apply(this, args)
    }
  })
  let writes = 0
  await page.route('**/api/v1/admin/redeem-codes', route => { writes += 1; return route.fulfill({ status: 201, json: {} }) })
  const dialog = await submitIssue(page)
  await expect(dialog.getByRole('alert')).toContainText('已暂停后续发放')
  expect(writes).toBe(0)
  expect(await pendingRecords(page)).toEqual([])
  expect(pageErrors).toEqual([])
})

for (const status of [400, 403, 408, 500, 200]) {
  test(`issuance response ${status} releases only explicit input or permission rejections`, async ({ page }) => {
    await mockApi(page, { portal: 'admin' })
    await page.route('**/api/v1/admin/redeem-codes*', route => route.request().method() === 'POST'
      ? route.fulfill({ status, json: { message: '测试回执' } })
      : route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
    const dialog = await submitIssue(page)
    if (status === 400 || status === 403) {
      await expect(dialog.getByRole('alert')).toHaveText('测试回执')
      await expect(dialog.getByRole('button', { name: '确认发放兑换码', exact: true })).toBeEnabled()
      expect(await pendingRecords(page)).toEqual([])
    } else {
      await expect(dialog).toContainText('发放结果待核对')
      await expect(dialog.getByRole('button', { name: '确认发放兑换码', exact: true })).toHaveCount(0)
      expect(await pendingRecords(page)).toHaveLength(1)
    }
  })
}

test('visual admin review-required task list', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T02:00:00Z'))
  await mockApi(page, { portal: 'admin' })
  const imageTask = { ...recoveryTask, id: 'tsk_image_review', kind: 'image', title: '人物参考图', mode: '文字生成图片', upstreamStatus: 'DELIVERY_REVIEW', duration: '', durationSec: 0, resolution: '', cost: 0.1 }
  await page.route('**/api/v1/admin/tasks?*', route => route.fulfill({ json: { items: [recoveryTask, imageTask], total: 2, page: 1, pageSize: 20, counts: { 全部: 2, 生成中: 2, 待核对: 2 } } }))
  await page.goto('/admin/tasks')
  await page.getByRole('combobox', { name: '任务状态' }).click()
  await page.getByRole('option', { name: '待核对', exact: true }).click()
  await expect(page.getByRole('button', { name: '查看任务 tsk_image_review', exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('review.png'), animations: 'disabled', fullPage: true })
  await expect(page).toHaveScreenshot('admin-review-required-tasks.png', { animations: 'disabled', fullPage: true })
})

test('visual admin uncertain redeem issuance review', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T02:00:00Z'))
  await mockApi(page, { portal: 'admin' })
  const server = issuanceServer(); server.issueMode = 'lost'; await server.attach(page)
  const dialog = await submitIssue(page)
  await expect(dialog).toContainText('发放结果待核对')
  await dialog.getByRole('button', { name: '重新读取本次发放' }).click()
  await expect(dialog.getByText('****-ABCD', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '停止本次发放', exact: true })).toBeDisabled()
  await page.evaluate(() => document.fonts.ready)
  const bounds = (await dialog.boundingBox())!
  const viewport = page.viewportSize()!
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height)
  await page.screenshot({ path: test.info().outputPath('review.png'), animations: 'disabled', fullPage: true })
  await expect(page).toHaveScreenshot('admin-uncertain-redeem-issuance.png', { animations: 'disabled', fullPage: true })
})

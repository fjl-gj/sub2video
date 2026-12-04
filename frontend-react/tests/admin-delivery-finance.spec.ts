import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

const createdAt = '2026-11-10T02:00:00Z'
const diagnosticTask = {
  ...fixtureTask, supplierCode: 'autodl', kind: 'video', createdAt, updatedAt: createdAt,
  upstreamWorkflowId: 'U30', providerRequestId: 'request_001', pollAttempts: 3,
  costSnapshot: { estimatedTotal: 0.12, currency: 'CNY', apiToken: 'DO-NOT-RENDER-TOKEN' },
  inputSnapshot: { signedUrl: 'DO-NOT-RENDER-URL' },
  refundAmount: 0, orderStatus: 'paid',
  providerEvents: [{ eventType: 'submitted', providerRequestId: 'request_001', upstreamStatus: 'QUEUED', createdAt, elapsedMs: 120,
    detail: { reason: '供应商已接收生成请求。', secret: 'DO-NOT-RENDER-EVENT-SECRET' } }],
}
const redeemCode = { id: '27', maskedCode: '****-ABCD', label: '首批邀请体验', amount: 5, maxUses: 10, usedCount: 1, status: 'active', createdAt, expiresAt: '2026-12-20T02:00:00Z', revokedAt: null }

async function openTask(page: Page) {
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
  return page.getByRole('dialog', { name: '任务详情', exact: true })
}

async function financeRoutes(page: Page) {
  const requests: string[] = []
  const writes: string[] = []
  let revoked = false
  await page.route('**/api/v1/admin/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    if (path.startsWith('/admin/redeem-codes') || path.endsWith('/transactions')) requests.push(`${path}${url.search}`)
    if (path === '/admin/redeem-codes/27/revoke' && request.method() === 'POST') {
      writes.push(path); revoked = true
      return route.fulfill({ json: { id: '27', revokedAt: createdAt, alreadyRevoked: false } })
    }
    const pageNumber = Number(url.searchParams.get('page') || '1')
    if (path === '/admin/customers/cus_1/transactions') return route.fulfill({ json: {
      customerId: 'cus_1', balance: 256, total: 21, page: pageNumber, pageSize: 20,
      items: [{ id: `ledger_${pageNumber}`, type: pageNumber === 1 ? '任务退款' : '兑换入账', typeCode: 'refund', amount: 0.18, balanceAfter: 256, description: pageNumber === 1 ? '生成失败退款' : '兑换码 ****-ABCD', refType: 'task', refId: 'tsk_1', taskId: pageNumber === 1 ? 'tsk_1' : '', createdAt }],
    } })
    if (path === '/admin/redeem-codes') return route.fulfill({ json: { items: [{ ...redeemCode, status: revoked ? 'revoked' : 'active', revokedAt: revoked ? createdAt : null }], total: 1, page: pageNumber, pageSize: 20 } })
    if (path === '/admin/redeem-codes/27/uses') return route.fulfill({ json: { items: [{ id: 'use_1', userId: 'cus_1', email: 'creator@example.test', displayName: '林默', amount: 5, createdAt }], total: 1, page: pageNumber, pageSize: 20 } })
    return route.fallback()
  })
  return { requests, writes }
}

test('task diagnostics expose safe execution fields and refresh running tasks', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  let reads = 0
  await page.route('**/api/v1/admin/tasks/tsk_1', route => {
    reads += 1
    return route.fulfill({ json: { ...diagnosticTask, status: '生成中', progress: 20 + reads } })
  })
  const dialog = await openTask(page)
  await expect(dialog.getByText('U30', { exact: true })).toBeVisible()
  await expect(dialog.getByText('upstream_1', { exact: true })).toBeVisible()
  await expect(dialog).toContainText('采购成本估算')
  await expect(dialog).toContainText('供应商已接收生成请求。')
  await expect(dialog).not.toContainText('DO-NOT-RENDER')
  await expect.poll(() => reads, { timeout: 8000 }).toBeGreaterThanOrEqual(2)
  const beforeRefresh = reads
  await dialog.getByRole('button', { name: '刷新任务详情' }).click()
  await expect.poll(() => reads).toBeGreaterThan(beforeRefresh)
})

test('refunded task recovery keeps refund and submits the current recovery version', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  let body: Record<string, unknown> | undefined
  await page.route('**/api/v1/admin/tasks/tsk_1', route => route.fulfill({ json: { ...diagnosticTask, status: '失败', refundAmount: 0.18, orderStatus: 'refunded', recoveryVersion: 'version_7', recoveryActions: ['continue', 'refund_accepted'] } }))
  await page.route('**/api/v1/admin/tasks/tsk_1/reconcile', route => {
    body = route.request().postDataJSON()
    return route.fulfill({ json: { task: { id: 'tsk_1', status: '生成中' }, refund: 0 } })
  })
  await openTask(page)
  await page.getByRole('button', { name: '处理交付异常', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '处理交付异常', exact: true })
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(dialog).toContainText('保持已有退款，免费补交付，不重新扣款')
  await dialog.getByLabel('核对依据（10–1000 字）').fill('已核实原供应商任务继续运行，保持已有退款补交付。')
  await expect(dialog.getByRole('button', { name: '确认处理', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认处理', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '任务详情', exact: true })).toBeVisible()
  expect(body).toEqual({ action: 'continue', recoveryVersion: 'version_7', evidence: '已核实原供应商任务继续运行，保持已有退款补交付。', confirmed: true })
})

test('recovery conflict blocks stale resubmission and explicitly reloads the task', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  let reads = 0
  let writes = 0
  await page.route('**/api/v1/admin/tasks/tsk_1', route => { reads += 1; return route.fulfill({ json: { ...diagnosticTask, kind: 'image', status: '生成中', upstreamStatus: 'DELIVERY_REVIEW', recoveryVersion: `version_${reads}`, recoveryActions: ['retry_delivery', 'refund_accepted'] } }) })
  await page.route('**/api/v1/admin/tasks/tsk_1/reconcile', route => { writes += 1; return route.fulfill({ status: 409, json: { message: '任务状态已变化，请刷新后核对。' } }) })
  await openTask(page)
  await page.getByRole('button', { name: '处理交付异常', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '处理交付异常', exact: true })
  await expect(dialog.getByRole('combobox', { name: '核对结果' })).toContainText('重试已生成图片的交付')
  await dialog.getByLabel('核对依据（10–1000 字）').fill('已核实图片生成结果已落盘，恢复交付存储服务。')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认处理', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('任务状态已变化，请刷新后核对。')
  await expect(dialog.getByRole('button', { name: '确认处理', exact: true })).toBeDisabled()
  const previousReads = reads
  await dialog.getByRole('button', { name: '重新读取任务', exact: true }).click()
  await expect.poll(() => reads).toBeGreaterThan(previousReads)
  expect(writes).toBe(1)
})

test('customer ledger paginates within the customer context without changing account data', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const { requests, writes } = await financeRoutes(page)
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '查看 林默', exact: true }).click()
  await page.getByRole('button', { name: '查看账务流水', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '客户账务流水', exact: true })
  await expect(dialog).toContainText('当前钱包余额 ¥256.00')
  await expect(dialog).toContainText('生成失败退款')
  await expect(dialog.getByRole('cell', { name: 'tsk_1', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(dialog).toContainText('兑换码 ****-ABCD')
  await expect(dialog).toContainText('第 2 / 2 页')
  await dialog.getByRole('button', { name: '返回客户资料', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '客户资料', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  expect(requests.some(value => value.includes('page=2'))).toBe(true)
  expect(writes).toEqual([])
})

test('redeem management filters masked records, shows use history and confirms revocation', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const { requests, writes } = await financeRoutes(page)
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '兑换码管理', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: '兑换码管理', exact: true })
  await expect(dialog).toContainText('****-ABCD')
  expect(requests[0]).not.toContain('status=all')
  await dialog.getByRole('textbox', { name: '搜索兑换码', exact: true }).fill('首批邀请')
  await dialog.getByRole('button', { name: '搜索兑换码', exact: true }).click()
  await expect.poll(() => requests.some(value => decodeURIComponent(value).includes('keyword=首批邀请'))).toBe(true)
  await dialog.getByRole('button', { name: '查看 ****-ABCD 使用记录', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '兑换码使用记录', exact: true })
  await expect(dialog).toContainText('creator@example.test')
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await dialog.getByRole('button', { name: '返回兑换码列表', exact: true }).click()
  await page.getByRole('button', { name: '停用 ****-ABCD', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '停用兑换码', exact: true })
  await expect(dialog.getByRole('button', { name: '确认停用兑换码', exact: true })).toBeDisabled()
  expect(writes).toEqual([])
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认停用兑换码', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '兑换码管理', exact: true })
  await expect(dialog).toContainText('已停用')
  await expect(dialog.getByRole('button', { name: '停用 ****-ABCD', exact: true })).toHaveCount(0)
  expect(writes).toEqual(['/admin/redeem-codes/27/revoke'])
})

test('rejected revocation stays in context without hiding the server error', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  await financeRoutes(page)
  await page.route('**/api/v1/admin/redeem-codes/27/revoke', route => route.fulfill({ status: 403, json: { message: '当前账号没有停用权限。' } }))
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '兑换码管理', exact: true }).click()
  await page.getByRole('button', { name: '停用 ****-ABCD', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '停用兑换码', exact: true })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认停用兑换码', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('当前账号没有停用权限。')
  await expect(dialog).toBeVisible()
})

test('short viewports keep the task heading fixed and recovery actions reachable', async ({ page }) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 560 })
  await mockApi(page, { portal: 'admin' })
  await page.route('**/api/v1/admin/tasks/tsk_1', route => route.fulfill({ json: {
    ...diagnosticTask, status: '生成中', upstreamStatus: 'EXECUTION_REVIEW', submitUncertain: true,
    recoveryVersion: createdAt, recoveryActions: ['continue', 'refund_accepted'],
  } }))
  const dialog = await openTask(page)
  const heading = dialog.getByRole('heading', { name: '任务详情', exact: true })
  const headingTop = (await heading.boundingBox())!.y
  const body = dialog.locator('.admin-operations-body')
  await body.hover()
  await page.mouse.wheel(0, 4000)
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await expect(dialog.getByRole('button', { name: '处理交付异常', exact: true })).toBeInViewport()
  expect((await heading.boundingBox())!.y).toBe(headingTop)
  expect(await body.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('task-diagnostics-scrolled.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: '处理交付异常', exact: true }).click()
  const form = page.getByRole('dialog', { name: '处理交付异常', exact: true })
  await form.getByLabel('核对依据（10–1000 字）').fill('已核对供应商实际受理状态，继续查询当前任务。')
  await form.getByRole('checkbox').check()
  await expect(form.getByRole('button', { name: '确认处理', exact: true })).toBeEnabled()
  await form.getByRole('button', { name: '确认处理', exact: true }).focus()
  await expect(form.getByRole('button', { name: '确认处理', exact: true })).toBeInViewport()
})

for (const kind of ['video', 'image']) test(`${kind} delivery review gives the creator truthful recovery guidance`, async ({ page }) => {
  await mockApi(page, { admin: false })
  await page.route('**/api/v1/client/tasks/tsk_1', route => route.fulfill({ json: {
    ...fixtureTask, kind, status: '生成中', progress: 90, reviewRequired: true,
    prompt: '参考素材生成', aspectRatio: '16:9', generateAudio: true,
    refundAmount: 0, failureReason: '', executionWaiting: true, deliveryStatus: 'pending',
    downloadUrl: '', createdAt, updatedAt: createdAt,
  } }))
  await page.goto('/app/tasks/tsk_1')
  await expect(page.getByRole('alert').filter({ hasText: '任务正在核对' })).toContainText('继续查询、交付或退款')
  await expect(page.getByRole('alert').filter({ hasText: '任务正在核对' })).not.toContainText('无法确认生成是否受理')
  await expect(page.getByRole('button', { name: kind === 'image' ? '下载图片' : '下载成片', exact: true })).toBeDisabled()
})

for (const surface of ['task-diagnostics', 'customer-ledger', 'redeem-codes'] as const) {
  test(`visual admin ${surface}`, async ({ page }) => {
    await mockApi(page, { portal: 'admin' })
    await financeRoutes(page)
    if (surface === 'task-diagnostics') {
      await page.route('**/api/v1/admin/tasks/tsk_1', route => route.fulfill({ json: diagnosticTask }))
      const dialog = await openTask(page)
      await expect(dialog).toContainText('供应商已接收生成请求。')
    } else {
      await page.goto('/admin/customers')
      if (surface === 'customer-ledger') {
        await page.getByRole('button', { name: '查看 林默', exact: true }).click()
        await page.getByRole('button', { name: '查看账务流水', exact: true }).click()
        await expect(page.getByRole('dialog')).toContainText('生成失败退款')
      } else {
        await page.getByRole('button', { name: '兑换码管理', exact: true }).click()
        await expect(page.getByRole('dialog')).toContainText('****-ABCD')
      }
    }
    const bounds = await page.getByRole('dialog').boundingBox()
    const viewport = page.viewportSize()!
    expect(bounds?.x).toBeGreaterThanOrEqual(0)
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(viewport.width)
    expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(viewport.height)
    await page.screenshot({ path: test.info().outputPath('review.png'), fullPage: true, animations: 'disabled' })
    await expect(page).toHaveScreenshot(`admin-${surface}.png`, { fullPage: true, animations: 'disabled' })
  })
}

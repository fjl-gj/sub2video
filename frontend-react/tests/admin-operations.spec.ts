import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

type Write = { path: string; method: string; body: Record<string, unknown> }
const offering = { id: 'exec_1', executionId: 'exec_1', supplierId: 'sup_1', supplierName: 'AutoDL', modelId: 'model_h3', modelName: 'H3', carrierName: 'MiniMax', modeId: 'mode_text', modeName: '文生视频', name: 'H3 标准执行', executionType: 'workflow', apiModelCode: '', apiVersion: '', workflowCode: 'verified_workflow', upstreamWorkflowId: 'verified_workflow', adapterCode: 'autodl_h3_v1', enabled: true, healthStatus: 'healthy', quotaStatus: 'available', priority: 20, minDurationSec: 5, maxDurationSec: 10, resolutions: ['768P'], aspectRatios: ['16:9'], minImages: 0, maxImages: 0, supportsGeneratedAudio: false }
const customer = { id: 'cus_1', email: 'creator@example.test', displayName: '林默', role: 'user', status: 'active', balance: 256, taskCount: 1, createdAt: '2026-11-10T02:00:00Z' }
const mode = { id: 'mode_text', code: 'text_to_video', name: '文生视频', description: '文字创作', status: 'published', sortOrder: 1 }

async function operations(page: Page, options?: { task?: 'unknown' | 'queued'; rejectPath?: string; rejectStatus?: number }) {
  await mockApi(page)
  const writes: Write[] = []
  let customers = [{ ...customer }]
  let issueReceipt: Record<string, unknown> | null = null
  let issueResolution: 'pending' | 'confirmed' | null = null
  const issueState = (requestId?: string) => ({ revision: issueResolution === 'confirmed' ? '2' : issueReceipt ? '1' : '0', pending: issueResolution === 'pending' ? issueReceipt : null, request: requestId ? issueReceipt : null, resolution: requestId ? issueResolution : null })
  let detail: Record<string, unknown> = { ...fixtureTask, supplierCode: 'autodl', createdAt: customer.createdAt, updatedAt: customer.createdAt }
  if (options?.task) detail = { ...detail, status: options.task === 'unknown' ? '生成中' : '排队中', upstreamStatus: options.task === 'unknown' ? 'SUBMIT_UNKNOWN' : '', submitUncertain: options.task === 'unknown', providerRequestId: '', upstreamTaskId: '' }
  await page.route('**/api/v1/admin/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const method = request.method()
    const list = (items: unknown[]) => ({ items, total: items.length, page: Number(url.searchParams.get('page') || 1), pageSize: Number(url.searchParams.get('pageSize') || 20) })
    if (method !== 'GET') {
      const body = (request.postData() ? request.postDataJSON() : {}) as Record<string, unknown>
      writes.push({ path, method, body })
      if (options?.rejectPath === path) return route.fulfill({ status: options.rejectStatus || 409, json: { code: 'OPERATION_REJECTED', message: '操作未生效，请核对后重试' } })
      if (path === '/admin/customers') { const next = { ...customer, id: 'cus_new', displayName: String(body.displayName), email: String(body.email), balance: 0, taskCount: 0 }; customers = [...customers, next]; return route.fulfill({ status: 201, json: { customer: next } }) }
      if (path === '/admin/customers/cus_1') { customers = customers.map(item => ({ ...item, ...body })); return route.fulfill({ json: { customer: customers[0] } }) }
      if (path.endsWith('/reset-password')) return route.fulfill({ json: { ok: true } })
      if (path === '/admin/redeem-codes') { issueReceipt = { ...body, recordId: '27', maskedCode: '****-ABCD', createdAt: customer.createdAt }; issueResolution = 'pending'; return route.fulfill({ status: 201, json: { ...issueReceipt, code: 'FIXTURE-ONLY-NOT-REDEEMABLE', alreadyIssued: false, resolution: 'pending', state: issueState(String(body.requestId)) } }) }
      if (path.startsWith('/admin/redeem-code-issuance/') && path.endsWith('/resolve')) { issueResolution = 'confirmed'; return route.fulfill({ json: { state: issueState(String(issueReceipt?.requestId)), resolution: 'confirmed', alreadyResolved: false } }) }
      if (path === '/admin/offerings' || path === '/admin/offerings/exec_1') return route.fulfill({ json: { ...offering, ...body } })
      if (path === '/admin/carriers' || path === '/admin/carriers/carrier_minimax') return route.fulfill({ json: { id: 'carrier_new', ...body } })
      if (path === '/admin/models' || path === '/admin/models/model_h3') return route.fulfill({ json: { id: 'model_new', ...body } })
      if (path === '/admin/supplier-costs') return route.fulfill({ json: { id: 'cost_1', ...body, version: 'v2' } })
      if (path === '/admin/retail-pricing') return route.fulfill({ json: { id: 'price_1', ...body, version: 'v2' } })
      if (path === '/admin/settings') return route.fulfill({ json: { storageProvider: 'minio', minioAccessKeyConfigured: true, minioSecretKeyConfigured: true } })
      if (path === '/admin/model-configurations') return route.fulfill({ json: { ok: true } })
      if (path === '/admin/creation-modes/mode_text') return route.fulfill({ json: { ...mode, ...body } })
      if (path.endsWith('/reconcile') || path.endsWith('/cancel')) { const refunded = path.endsWith('/cancel') || body.action === 'refund'; detail = { ...detail, upstreamStatus: refunded ? path.endsWith('/cancel') ? 'CANCELLED_BY_ADMIN' : 'FAILED' : 'RECONCILED', status: refunded ? '失败' : '生成中', submitUncertain: false }; return route.fulfill({ json: { task: { id: 'tsk_1', status: detail.status, upstreamStatus: detail.upstreamStatus }, refund: refunded ? 0.18 : 0, alreadyResolved: false } }) }
      return route.fulfill({ status: 501, json: { message: `Mock 写接口未覆盖: ${method} ${path}` } })
    }
    if (path === '/admin/redeem-code-issuance') return route.fulfill({ json: issueState(url.searchParams.get('requestId') || undefined) })
    if (path === '/admin/customers') return route.fulfill({ json: list(customers) })
    if (path === '/admin/carriers') return route.fulfill({ json: { carriers: [{ id: 'carrier_minimax', code: 'minimax', name: 'MiniMax', description: '', enabled: true }], models: [{ id: 'model_h3', carrierId: 'carrier_minimax', code: 'h3', name: 'H3', description: '', enabled: true }] } })
    if (path === '/admin/creation-modes') return route.fulfill({ json: { items: [mode] } })
    if (path === '/admin/offerings') return route.fulfill({ json: list([offering]) })
    if (path === '/admin/model-configurations') return route.fulfill({ json: { items: [] } })
    if (path === '/admin/supplier-costs') return route.fulfill({ json: list([{ id: 'cost_1', executionId: 'exec_1', resolution: '768P', generateAudio: false, peakPerSecond: 0.02, offpeakPerSecond: 0.01, currency: 'CNY', status: 'active', version: 'v1' }]) })
    if (path === '/admin/retail-pricing') return route.fulfill({ json: list([{ id: 'price_1', modeId: 'mode_text', modeName: '文生视频', name: '标准售价', resolution: '768P', generateAudio: false, pricePerSecond: 0.03, status: 'active', version: 'v1' }]) })
    if (path === '/admin/settings') return route.fulfill({ json: { storageProvider: 'minio', minioEndpoint: 'http://storage.example.test:9000', minioBucket: 'test-media', minioPublicBase: '', minioUseSsl: false, minioAccessKey: '', minioSecretKey: '', minioAccessKeyConfigured: true, minioSecretKeyConfigured: true, cosSecretId: '', cosSecretIdConfigured: false, cosSecretKeyConfigured: false, cosBucket: '', cosRegion: '', cosUseIntranet: false } })
    if (path === '/admin/tasks/tsk_1') return route.fulfill({ json: detail })
    return route.fallback()
  })
  return writes
}

async function openCustomer(page: Page) { await page.goto('/admin/customers'); await page.getByRole('row').filter({ hasText: 'creator@example.test' }).getByRole('button', { name: /查看/ }).click() }
async function openSupplier(page: Page) { await page.goto('/admin/suppliers'); await page.getByRole('button', { name: '配置 AutoDL', exact: true }).click(); await expect(page.getByRole('heading', { name: 'AutoDL', exact: true })).toBeVisible() }
async function openPlatform(page: Page, tab: string) { await page.goto('/admin/suppliers'); await page.getByRole('button', { name: '平台配置', exact: true }).click(); await page.getByRole('tab', { name: tab, exact: true }).click() }

test('creates an ordinary customer without a balance or admin role field', async ({ page }) => {
  const writes = await operations(page)
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '创建客户', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '创建客户', exact: true })
  await dialog.getByLabel('姓名', { exact: true }).fill('测试客户')
  await dialog.getByLabel('邮箱', { exact: true }).fill('new-customer@example.test')
  await dialog.getByLabel('初始密码').fill('FixturePassword123!')
  await expect(dialog).toContainText('初始余额 ¥0.00')
  await dialog.getByRole('button', { name: '创建客户', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes).toHaveLength(1)
  expect(writes[0].body).toEqual({ displayName: '测试客户', email: 'new-customer@example.test', password: 'FixturePassword123!' })
})

test('customer freeze requires confirmation and preserves errors without optimistic success', async ({ page }) => {
  const writes = await operations(page, { rejectPath: '/admin/customers/cus_1' })
  await openCustomer(page)
  await page.getByRole('button', { name: '冻结账号', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '冻结客户账号', exact: true })
  await expect(dialog.getByRole('button', { name: '确认冻结', exact: true })).toBeDisabled()
  expect(writes).toEqual([])
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认冻结', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('操作未生效，请核对后重试')
  expect(writes[0].body).toEqual({ status: 'frozen' })
  await expect(dialog).toBeVisible()
})

test('customer role changes require explicit confirmation', async ({ page }) => {
  const writes = await operations(page)
  await openCustomer(page)
  await page.getByRole('button', { name: '编辑资料', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑客户资料', exact: true })
  await dialog.getByRole('combobox', { name: '账号角色' }).click()
  await page.getByRole('option', { name: '管理员', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '保存客户资料', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '保存客户资料', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0].body).toEqual({ displayName: '林默', role: 'admin' })
})

test('password reset requires matching values and confirmation', async ({ page }) => {
  const writes = await operations(page)
  await openCustomer(page)
  await page.getByRole('button', { name: '重置密码', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '重置客户密码', exact: true })
  await dialog.getByLabel('新密码', { exact: true }).fill('FixturePassword123!')
  await dialog.getByLabel('再次输入新密码').fill('DifferentPassword123!')
  await dialog.getByRole('checkbox').check()
  await expect(dialog.getByRole('button', { name: '确认重置密码', exact: true })).toBeDisabled()
  await dialog.getByLabel('再次输入新密码').fill('FixturePassword123!')
  await dialog.getByRole('button', { name: '确认重置密码', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0]).toMatchObject({ path: '/admin/customers/cus_1/reset-password', body: { newPassword: 'FixturePassword123!' } })
})

test('issues a bearer redeem code only after confirmation and clears it on close', async ({ page }) => {
  const writes = await operations(page)
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '发放钱包兑换码', exact: true })
  await expect(dialog).toContainText('兑换码不绑定客户')
  await expect(dialog.getByRole('button', { name: '确认发放兑换码', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认发放兑换码', exact: true }).click()
  await expect(dialog.getByLabel('新发放的兑换码')).toHaveValue('FIXTURE-ONLY-NOT-REDEEMABLE')
  expect(writes[0].body).toMatchObject({ amount: 1, maxUses: 1 })
  expect(writes[0].body).not.toHaveProperty('customerId')
  await dialog.getByRole('button', { name: '已保存，关闭', exact: true }).click()
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  await expect(page.getByLabel('新发放的兑换码')).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toMatchObject({ path: `/admin/redeem-code-issuance/${writes[0].body.requestId}/resolve`, body: { action: 'confirm', expectedRevision: '1' } })
})

test('editing execution sends all existing capability fields rather than a lossy patch', async ({ page }) => {
  const writes = await operations(page)
  await openSupplier(page)
  await page.getByRole('button', { name: '编辑执行 H3 标准执行', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑执行配置', exact: true })
  await dialog.getByLabel('执行名称', { exact: true }).fill('H3 正式执行')
  await dialog.getByRole('checkbox', { name: '我已核对供应商工作流与上述能力，保存仅影响之后的新任务' }).check()
  await dialog.getByRole('button', { name: '保存执行配置', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0]).toMatchObject({ path: '/admin/offerings/exec_1', method: 'PATCH', body: { name: 'H3 正式执行', enabled: true, priority: 20, minImages: 0, maxImages: 0, supportsGeneratedAudio: false, executionType: 'workflow', adapterCode: 'autodl_h3_v1', workflowCode: 'verified_workflow', upstreamWorkflowId: 'verified_workflow', resolutions: ['768P'], aspectRatios: ['16:9'] } })
})

test('new execution configuration binds an existing model and mode', async ({ page }) => {
  const writes = await operations(page)
  await openSupplier(page)
  await page.getByRole('button', { name: '新增执行配置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新增执行配置', exact: true })
  await dialog.getByLabel('执行名称', { exact: true }).fill('H3 新工作流')
  await dialog.getByLabel('供应商工作流编码').fill('provider_verified_workflow')
  await dialog.getByLabel('分辨率', { exact: true }).fill('768P')
  await dialog.getByRole('checkbox', { name: '我已核对供应商工作流与上述能力，保存仅影响之后的新任务' }).check()
  await dialog.getByRole('button', { name: '保存执行配置', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0]).toMatchObject({ path: '/admin/offerings', method: 'POST', body: { supplierId: 'sup_1', modelId: 'model_h3', modeId: 'mode_text', enabled: false, executionType: 'workflow' } })
})

test('procurement cost is written against the returned execution identity', async ({ page }) => {
  const writes = await operations(page)
  await openSupplier(page)
  await page.getByRole('button', { name: '采购成本 H3 标准执行', exact: true }).click()
  await page.getByRole('button', { name: '编辑成本 768P', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '采购成本', exact: true })
  await dialog.getByLabel('高峰成本（元/秒）').fill('0.025')
  await dialog.getByRole('checkbox', { name: '我已核对供应商结算成本，本次保存不修改已有任务快照' }).check()
  await dialog.getByRole('button', { name: '保存采购成本', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '添加成本规则', exact: true })).toBeVisible()
  expect(writes[0]).toMatchObject({ path: '/admin/supplier-costs', body: { executionId: 'exec_1', resolution: '768P', generateAudio: false, peakPerSecond: 0.025, offpeakPerSecond: 0.01, currency: 'CNY', status: 'active' } })
})

test('client model policy is separately confirmed and uses the existing mode contract', async ({ page }) => {
  const writes = await operations(page)
  await openSupplier(page)
  await page.getByRole('button', { name: '客户端显示 H3 标准执行', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '客户端显示策略', exact: true })
  await dialog.getByRole('checkbox', { name: '向客户端开放这个模型与模式' }).check()
  await dialog.getByRole('checkbox', { name: '我已确认此设置影响该模型与模式的全部供应商' }).check()
  await dialog.getByRole('button', { name: '保存显示策略', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0]).toMatchObject({ path: '/admin/model-configurations', body: { modelId: 'model_h3', workflowId: 'mode_text', enabled: true, defaultDuration: 5, defaultResolution: '768P' } })
})

test('carrier creation and model editing stay within the supplier configuration context', async ({ page }) => {
  const writes = await operations(page)
  await openPlatform(page, '模型目录')
  await page.getByRole('button', { name: '添加承运商', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: '添加承运商', exact: true })
  await dialog.getByLabel('承运商名称').fill('测试承运商')
  await dialog.getByLabel('目录标识').fill('test-carrier')
  await dialog.getByRole('button', { name: '保存目录记录', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: '编辑模型 H3', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '编辑模型', exact: true })
  await dialog.getByLabel('模型名称').fill('H3 更新说明')
  await dialog.getByRole('button', { name: '保存目录记录', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes.map(write => [write.path, write.method])).toEqual([['/admin/carriers', 'POST'], ['/admin/models/model_h3', 'PATCH']])
})

test('client pricing and mode availability require explicit impact confirmation', async ({ page }) => {
  const writes = await operations(page)
  await openPlatform(page, '模式与售价')
  await page.getByRole('button', { name: '编辑售价 文生视频 768P', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: '编辑客户售价', exact: true })
  await dialog.getByLabel('对客单价（元/秒）').fill('0.04')
  await dialog.getByRole('checkbox', { name: '我已核对售价，此价格影响该模式的所有模型和后续新任务' }).check()
  await dialog.getByRole('button', { name: '保存客户售价', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: '调整模式 文生视频', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '调整创作模式', exact: true })
  await dialog.getByRole('combobox', { name: '客户端开放状态' }).click()
  await page.getByRole('option', { name: '停用', exact: true }).click()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '保存开放状态', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0]).toMatchObject({ path: '/admin/retail-pricing', body: { modeId: 'mode_text', resolution: '768P', pricePerSecond: 0.04 } })
  expect(writes[1]).toMatchObject({ path: '/admin/creation-modes/mode_text', body: { status: 'disabled' } })
})

test('storage settings keep all four existing credentials write-only and omit blank replacements', async ({ page }) => {
  const writes = await operations(page)
  await openPlatform(page, '交付存储')
  const dialog = page.getByRole('dialog', { name: '平台生成配置', exact: true })
  await expect(dialog.getByLabel('MinIO Access Key', { exact: true })).toHaveValue('')
  await expect(dialog.getByLabel('MinIO Secret Key', { exact: true })).toHaveValue('')
  await dialog.getByLabel('MinIO 存储桶').fill('test-reviewed-media')
  await dialog.getByRole('checkbox', { name: '我已确认存储地址、凭据和既有文件访问条件' }).check()
  await dialog.getByRole('button', { name: '保存存储配置', exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].body).toMatchObject({ storageProvider: 'minio', minioBucket: 'test-reviewed-media' })
  for (const key of ['minioAccessKey', 'minioSecretKey', 'cosSecretId', 'cosSecretKey', 'initialBalance', 'smtpPassword']) expect(writes[0].body).not.toHaveProperty(key)
})

test('supplier configuration save failures stay visible and do not imply success', async ({ page }) => {
  const writes = await operations(page, { rejectPath: '/admin/offerings/exec_1', rejectStatus: 403 })
  await openSupplier(page)
  await page.getByRole('button', { name: '编辑执行 H3 标准执行', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑执行配置', exact: true })
  await dialog.getByRole('checkbox', { name: '我已核对供应商工作流与上述能力，保存仅影响之后的新任务' }).check()
  await dialog.getByRole('button', { name: '保存执行配置', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('操作未生效，请核对后重试')
  await expect(dialog).toBeVisible()
  expect(writes).toHaveLength(1)
})

test('unknown submissions require provider evidence and confirmation before resuming', async ({ page }) => {
  const writes = await operations(page, { task: 'unknown' })
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
  await page.getByRole('button', { name: '核对上游任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '核对提交结果', exact: true })
  await dialog.getByLabel('已核实的上游任务号', { exact: true }).fill('verified-provider-task')
  await dialog.getByLabel('核对依据（10–1000 字）').fill('已向锁定供应商核实，此任务属于当前客户请求。')
  await expect(dialog.getByRole('button', { name: '确认关联并继续查询', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认关联并继续查询', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0]).toMatchObject({ path: '/admin/tasks/tsk_1/reconcile', body: { action: 'resume', upstreamTaskId: 'verified-provider-task', confirmed: true } })
  expect(writes[0].body.evidence).toBeTruthy()
  expect(writes).toHaveLength(1)
})

test('unaccepted refund requires explicit provider confirmation and preserves a conflict', async ({ page }) => {
  const writes = await operations(page, { task: 'unknown', rejectPath: '/admin/tasks/tsk_1/reconcile' })
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
  await page.getByRole('button', { name: '核对上游任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '核对提交结果', exact: true })
  await dialog.getByRole('combobox', { name: '核对结果' }).click()
  await page.getByRole('option', { name: '供应商确认未受理：退款', exact: true }).click()
  await dialog.getByLabel('核对依据（10–1000 字）').fill('已联系供应商人工核对，确认当前请求未受理、未创建任务。')
  await expect(dialog.getByRole('button', { name: '确认未受理并退款', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox', { name: '我已获得供应商确认：当前请求未受理且未创建任务' }).check()
  await dialog.getByRole('button', { name: '确认未受理并退款', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('操作未生效，请核对后重试')
  expect(writes[0].body).toMatchObject({ action: 'refund', confirmed: true })
  expect(writes[0].body).not.toHaveProperty('upstreamTaskId')
})

test('ordinary cancellation is offered only before provider submission and requires confirmation', async ({ page }) => {
  const writes = await operations(page, { task: 'queued' })
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
  await page.getByRole('button', { name: '取消并按规则退款', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '取消尚未提交的任务', exact: true })
  await expect(dialog.getByRole('button', { name: '确认取消任务', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认取消任务', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes[0].path).toBe('/admin/tasks/tsk_1/cancel')
  expect(writes).toHaveLength(1)
})

test('customers can be frozen and unfrozen without changing their wallet', async ({ page }) => {
  const writes = await operations(page)
  await openCustomer(page)
  await page.getByRole('button', { name: '冻结账号', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: '冻结客户账号', exact: true })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认冻结', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: '解冻账号', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '解冻客户账号', exact: true })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认解冻', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes.map(write => write.body)).toEqual([{ status: 'frozen' }, { status: 'active' }])
  await expect(page.getByRole('dialog', { name: '客户资料', exact: true })).toContainText('¥256.00')
})

test('the current administrator cannot freeze or lower their own role', async ({ page }) => {
  const writes = await operations(page)
  await page.route('**/api/v1/admin/customers?*', route => route.fulfill({ json: { items: [{ ...customer, id: 'usr_fixture', role: 'admin' }], total: 1, page: 1, pageSize: 20 } }))
  await openCustomer(page)
  await expect(page.getByRole('button', { name: '冻结账号', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '编辑资料', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '账号角色' })).toBeDisabled()
  expect(writes).toEqual([])
})

const rejectedCases = [
  ['create', '/admin/customers'], ['password', '/admin/customers/cus_1/reset-password'], ['code', '/admin/redeem-codes'],
  ['cost', '/admin/supplier-costs'], ['policy', '/admin/model-configurations'], ['price', '/admin/retail-pricing'],
  ['storage', '/admin/settings'], ['mode', '/admin/creation-modes/mode_text'], ['model', '/admin/models/model_h3'],
  ['carrier', '/admin/carriers'], ['cancel', '/admin/tasks/tsk_1/cancel'],
] as const

for (const [kind, path] of rejectedCases) {
  test(`rejected ${kind} write stays in context without a success state`, async ({ page }) => {
    const writes = await operations(page, { rejectPath: path, rejectStatus: 403, ...(kind === 'cancel' ? { task: 'queued' as const } : {}) })
    let title: string
    let submit: string
    if (kind === 'create') {
      await page.goto('/admin/customers')
      await page.getByRole('button', { name: '创建客户', exact: true }).click()
      title = '创建客户'; submit = '创建客户'
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      await dialog.getByLabel('姓名', { exact: true }).fill('测试客户')
      await dialog.getByLabel('邮箱', { exact: true }).fill('blocked@example.test')
      await dialog.getByLabel('初始密码').fill('FixturePassword123!')
    } else if (kind === 'password') {
      await openCustomer(page)
      await page.getByRole('button', { name: '重置密码', exact: true }).click()
      title = '重置客户密码'; submit = '确认重置密码'
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      await dialog.getByLabel('新密码', { exact: true }).fill('FixturePassword123!')
      await dialog.getByLabel('再次输入新密码').fill('FixturePassword123!')
      await dialog.getByRole('checkbox').check()
    } else if (kind === 'code') {
      await page.goto('/admin/customers')
      await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
      title = '发放钱包兑换码'; submit = '确认发放兑换码'
      await page.getByRole('dialog', { name: title, exact: true }).getByRole('checkbox').check()
    } else if (kind === 'cost' || kind === 'policy') {
      await openSupplier(page)
      if (kind === 'cost') {
        await page.getByRole('button', { name: '采购成本 H3 标准执行', exact: true }).click()
        await page.getByRole('button', { name: '编辑成本 768P', exact: true }).click()
        title = '采购成本'; submit = '保存采购成本'
        await page.getByRole('dialog', { name: title, exact: true }).getByRole('checkbox', { name: '我已核对供应商结算成本，本次保存不修改已有任务快照' }).check()
      } else {
        await page.getByRole('button', { name: '客户端显示 H3 标准执行', exact: true }).click()
        title = '客户端显示策略'; submit = '保存显示策略'
        await page.getByRole('dialog', { name: title, exact: true }).getByRole('checkbox', { name: '我已确认此设置影响该模型与模式的全部供应商' }).check()
      }
    } else if (kind === 'price' || kind === 'mode') {
      await openPlatform(page, '模式与售价')
      await page.getByRole('button', { name: kind === 'price' ? '编辑售价 文生视频 768P' : '调整模式 文生视频', exact: true }).click()
      title = kind === 'price' ? '编辑客户售价' : '调整创作模式'
      submit = kind === 'price' ? '保存客户售价' : '保存开放状态'
      await page.getByRole('dialog', { name: title, exact: true }).getByRole('checkbox', { name: kind === 'price' ? '我已核对售价，此价格影响该模式的所有模型和后续新任务' : '我已确认该模式的设置会影响所有客户的新任务' }).check()
    } else if (kind === 'storage') {
      await openPlatform(page, '交付存储')
      title = '平台生成配置'; submit = '保存存储配置'
      await page.getByRole('dialog', { name: title, exact: true }).getByRole('checkbox', { name: '我已确认存储地址、凭据和既有文件访问条件' }).check()
    } else if (kind === 'model' || kind === 'carrier') {
      await openPlatform(page, '模型目录')
      await page.getByRole('button', { name: kind === 'model' ? '编辑模型 H3' : '添加承运商', exact: true }).click()
      title = kind === 'model' ? '编辑模型' : '添加承运商'; submit = '保存目录记录'
      if (kind === 'carrier') {
        await page.getByRole('dialog', { name: title, exact: true }).getByLabel('承运商名称').fill('受限承运商')
        await page.getByRole('dialog', { name: title, exact: true }).getByLabel('目录标识').fill('restricted-carrier')
      }
    } else {
      await page.goto('/admin/tasks')
      await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
      await page.getByRole('button', { name: '取消并按规则退款', exact: true }).click()
      title = '取消尚未提交的任务'; submit = '确认取消任务'
      await page.getByRole('dialog', { name: title, exact: true }).getByRole('checkbox').check()
    }
    const dialog = page.getByRole('dialog', { name: title, exact: true })
    await dialog.getByRole('button', { name: submit, exact: true }).click()
    await expect(dialog.getByRole('alert')).toHaveText('操作未生效，请核对后重试')
    await expect(dialog).toBeVisible()
    expect(writes).toHaveLength(1)
    expect(writes[0].path).toBe(path)
  })
}

test('malformed code issuance does not invent a code or report completion', async ({ page }) => {
  await operations(page)
  await page.route('**/api/v1/admin/redeem-codes', route => route.fulfill({ json: {} }))
  await page.goto('/admin/customers')
  await page.getByRole('button', { name: '发放兑换码', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '发放钱包兑换码', exact: true })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认发放兑换码', exact: true }).click()
  await expect(dialog.getByRole('alert').last()).toContainText('发放回执不完整')
  await expect(dialog.getByLabel('新发放的兑换码')).toHaveCount(0)
})

test('a known provider task cannot be replaced or refunded as unaccepted', async ({ page }) => {
  const writes = await operations(page, { task: 'unknown' })
  await page.route('**/api/v1/admin/tasks/tsk_1', route => route.fulfill({ json: { ...fixtureTask, status: '生成中', upstreamStatus: 'SUBMIT_UNKNOWN', providerRequestId: 'known-provider-task', upstreamTaskId: 'known-provider-task', submitUncertain: true } }))
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
  await page.getByRole('button', { name: '核对上游任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '核对提交结果', exact: true })
  await expect(dialog.getByLabel('已核实的上游任务号', { exact: true })).toBeDisabled()
  await expect(dialog.getByLabel('已核实的上游任务号', { exact: true })).toHaveValue('known-provider-task')
  await dialog.getByRole('combobox', { name: '核对结果' }).click()
  await expect(page.getByRole('option', { name: '供应商确认未受理：退款', exact: true })).toHaveCount(0)
  expect(writes).toEqual([])
})

test('an inconsistent queued unknown task does not expose reconciliation or cancellation', async ({ page }) => {
  const writes = await operations(page, { task: 'unknown' })
  await page.route('**/api/v1/admin/tasks/tsk_1', route => route.fulfill({ json: { ...fixtureTask, status: '排队中', upstreamStatus: 'SUBMIT_UNKNOWN', providerRequestId: '', upstreamTaskId: '', submitUncertain: true } }))
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_1', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '任务详情', exact: true })
  await expect(dialog.getByText('SUBMIT_UNKNOWN', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '核对上游任务', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '取消并按规则退款', exact: true })).toHaveCount(0)
  expect(writes).toEqual([])
})

test('historical foreign-currency costs are displayed without silently converting or overwriting currency', async ({ page }) => {
  const writes = await operations(page)
  await page.route('**/api/v1/admin/supplier-costs?*', route => route.fulfill({ json: { items: [{ id: 'cost_usd', executionId: 'exec_1', resolution: '768P', generateAudio: false, peakPerSecond: 1, offpeakPerSecond: 0.5, currency: 'USD', status: 'active' }], total: 1, page: 1, pageSize: 100 } }))
  await openSupplier(page)
  await page.getByRole('button', { name: '采购成本 H3 标准执行', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '采购成本', exact: true })).toContainText('1 USD')
  await page.getByRole('button', { name: '编辑成本 768P', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '采购成本', exact: true })
  await expect(dialog.getByRole('alert')).toContainText('本界面不会自动换算或覆盖币种')
  await dialog.getByRole('checkbox', { name: '我已核对供应商结算成本，本次保存不修改已有任务快照' }).check()
  await expect(dialog.getByRole('button', { name: '保存采购成本', exact: true })).toBeDisabled()
  expect(writes).toEqual([])
})

test('existing unverified API execution configurations are not silently rewritten as workflows', async ({ page }) => {
  const writes = await operations(page)
  await page.route('**/api/v1/admin/offerings?*', route => route.fulfill({ json: { items: [{ ...offering, executionType: 'api', apiModelCode: 'unverified-api-model' }], total: 1, page: 1, pageSize: 20 } }))
  await openSupplier(page)
  await page.getByRole('button', { name: '编辑执行 H3 标准执行', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑执行配置', exact: true })
  await expect(dialog.getByRole('alert')).toContainText('此 API 执行配置不在本界面变更')
  await dialog.getByRole('checkbox', { name: '我已核对供应商工作流与上述能力，保存仅影响之后的新任务' }).check()
  await expect(dialog.getByRole('button', { name: '保存执行配置', exact: true })).toBeDisabled()
  expect(writes).toEqual([])
})

for (const [name, snapshot] of [['supplier', 'admin-supplier-configuration.png'], ['storage', 'admin-storage-configuration.png'], ['customer', 'admin-customer-operations.png']] as const) {
  test(`visual ${name} operations`, async ({ page }) => {
    await operations(page)
    if (name === 'supplier') { await openSupplier(page); await expect(page.getByRole('button', { name: '编辑执行 H3 标准执行', exact: true })).toBeVisible() }
    else if (name === 'storage') { await openPlatform(page, '交付存储'); await expect(page.getByLabel('MinIO 存储桶')).toHaveValue('test-media') }
    else { await openCustomer(page); await page.getByRole('button', { name: '编辑资料', exact: true }).click(); await expect(page.getByLabel('客户姓名')).toHaveValue('林默') }
    const width = await page.evaluate(() => ({ body: document.documentElement.scrollWidth, viewport: window.innerWidth }))
    expect(width.body).toBeLessThanOrEqual(width.viewport)
    await expect(page).toHaveScreenshot(snapshot, { fullPage: true, animations: 'disabled' })
  })
}

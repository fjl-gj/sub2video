import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type { AdminOffering } from '../src/features/admin/contracts'

type Policy = {
  modelId: string
  modelName: string
  workflowId: string
  workflowName: string
  enabled: boolean
  recommendationRank: number
  displayBadge: string
  defaultDuration: number
  defaultResolution: string
  preferredExecutionId: string | null
  revision: number
}
type PolicyWrite = Omit<Policy, 'modelName' | 'workflowName' | 'revision'> & { expectedRevision: number }

const initialPolicy: Policy = {
  modelId: 'model_h3', modelName: 'H3', workflowId: 'mode_multi', workflowName: '多图生成视频',
  enabled: true, recommendationRank: 7, displayBadge: '常用模型', defaultDuration: 15, defaultResolution: '768P',
  preferredExecutionId: null, revision: 4,
}
const u08: AdminOffering = {
  id: 'exec_u08', executionId: 'exec_u08', supplierId: 'sup_1', supplierName: '主供应商',
  modelId: 'model_h3', modelName: 'H3', carrierName: 'MiniMax', modeId: 'mode_multi', modeName: '多图生成视频',
  name: 'U08 多图高速', executionType: 'workflow', apiModelCode: '', apiVersion: '',
  workflowCode: 'minimax_h3_zm_u08', upstreamWorkflowId: 'minimax_h3_zm_u08', adapterCode: 'autodl_h3_v1',
  enabled: true, healthStatus: 'healthy', quotaStatus: 'available', priority: 20,
  minDurationSec: 1, maxDurationSec: 15, resolutions: ['480P', '768P'], aspectRatios: ['16:9', '9:16'],
  minImages: 1, maxImages: 9, supportsGeneratedAudio: true,
}
const u30: AdminOffering = {
  ...u08, id: 'exec_u30', executionId: 'exec_u30', supplierId: 'sup_other', supplierName: '另一家供应商',
  name: 'U30 多图超清', workflowCode: 'minimax_h3_zm_u30', upstreamWorkflowId: 'minimax_h3_zm_u30',
  resolutions: ['480P', '768P', '960P'],
}
const offerings: AdminOffering[] = [
  u08,
  ...Array.from({ length: 22 }, (_, index) => ({
    ...u08, id: `exec_text_${index}`, executionId: `exec_text_${index}`, modeId: 'mode_text', modeName: '文生视频',
    name: `文生执行 ${index}`, workflowCode: 'minimax_h3_lightx2v_no_pic', upstreamWorkflowId: 'minimax_h3_lightx2v_no_pic', minImages: 0, maxImages: 0,
  })),
  u30,
  { ...u08, id: 'exec_other_model', executionId: 'exec_other_model', modelId: 'model_other', name: '不属于H3的工作流' },
  { ...u08, id: 'exec_api', executionId: 'exec_api', name: '独立API执行', executionType: 'api', workflowCode: '', apiModelCode: 'unverified-api' },
  { ...u08, id: 'exec_disabled', executionId: 'exec_disabled', name: 'U24 多图升级', workflowCode: 'minimax_h3_zm_u24', upstreamWorkflowId: 'minimax_h3_zm_u24', enabled: false },
]

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

async function setup(page: Page, policy: Partial<Policy> = {}) {
  await mockApi(page, { portal: 'admin' })
  const state = {
    policy: { ...initialPolicy, ...policy },
    writes: [] as PolicyWrite[],
    otherWrites: [] as string[],
    offeringRequests: [] as URL[],
    policyReads: 0,
    rejectSave: false,
    conflict: false,
    offeringGate: null as Promise<void> | null,
    rejectOfferings: false,
  }
  await page.route('**/api/v1/admin/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace('/api/v1', '')
    if (path === '/admin/model-configurations') {
      if (request.method() === 'GET') {
        state.policyReads += 1
        return route.fulfill({ json: { items: [state.policy] } })
      }
      expect(request.method()).toBe('PUT')
      const body = request.postDataJSON() as PolicyWrite
      state.writes.push(body)
      if (state.rejectSave) return route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: '工作流设置保存暂时失败' } })
      if (state.conflict) {
        state.conflict = false
        state.policy = { ...state.policy, preferredExecutionId: u08.id, revision: state.policy.revision + 1 }
        return route.fulfill({ status: 409, json: { code: 'WORKFLOW_SELECTION_CHANGED', message: '工作流设置已被其他管理员更新' } })
      }
      expect(body.expectedRevision).toBe(state.policy.revision)
      const { expectedRevision, ...next } = body
      state.policy = { ...state.policy, ...next, revision: expectedRevision + 1 }
      return route.fulfill({ json: { ok: true } })
    }
    if (path === '/admin/offerings') {
      expect(request.method()).toBe('GET')
      state.offeringRequests.push(url)
      if (state.offeringGate) await state.offeringGate
      if (state.rejectOfferings) return route.fulfill({ status: 503, json: { message: '执行配置读取失败，请重试' } })
      if (url.searchParams.has('page') || url.searchParams.has('pageSize')) {
        const current = Number(url.searchParams.get('page') || 1), size = Number(url.searchParams.get('pageSize') || 20)
        return route.fulfill({ json: { items: offerings.slice((current - 1) * size, current * size), total: offerings.length, page: current, pageSize: size } })
      }
      return route.fulfill({ json: { items: offerings } })
    }
    if (path === '/admin/carriers') return route.fulfill({ json: {
      carriers: [{ id: 'carrier_minimax', code: 'minimax', name: 'MiniMax', enabled: true }],
      models: [{ id: 'model_h3', carrierId: 'carrier_minimax', code: 'h3', name: 'H3', enabled: true }],
    } })
    if (path === '/admin/creation-modes') return route.fulfill({ json: { items: [
      { id: 'mode_multi', code: 'multi_image_to_video', name: '多图生成视频', description: '', status: 'published', sortOrder: 1 },
      { id: 'mode_text', code: 'text_to_video', name: '文生视频', description: '', status: 'published', sortOrder: 2 },
    ] } })
    if (request.method() !== 'GET') state.otherWrites.push(`${request.method()} ${path}`)
    return route.fallback()
  })
  await page.goto('/admin/suppliers')
  return state
}

async function openEditor(page: Page) {
  await page.getByRole('button', { name: '工作流设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '工作流设置', exact: true })
  await settings.getByRole('button', { name: '调整工作流 H3 多图生成视频', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '调整工作流', exact: true })
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toBeEnabled()
  return editor
}

async function choose(editor: Locator, name: 'AUTO' | 'U08' | 'U30') {
  await editor.getByRole('combobox', { name: '工作流选择', exact: true }).click()
  await editor.page().getByRole('option', { name: name === 'AUTO' ? '自动选择（最低成本）' : new RegExp(name), exact: name === 'AUTO' }).click()
}

async function save(editor: Locator) {
  await editor.getByRole('checkbox', { name: '我已确认此设置用于该模型与创作模式的后续新任务', exact: true }).check()
  await editor.getByRole('button', { name: '保存工作流设置', exact: true }).click()
}

async function returnToEditor(page: Page) {
  const settings = page.getByRole('dialog', { name: '工作流设置', exact: true })
  await expect(settings).toBeVisible()
  await settings.getByRole('button', { name: '调整工作流 H3 多图生成视频', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '调整工作流', exact: true })
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toBeEnabled()
  return editor
}

test('AUTO, fixed U30, fixed U08 and AUTO again save exact execution identities and read back the selected policy', async ({ page }) => {
  const state = await setup(page)
  let editor = await openEditor(page)
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('自动选择（最低成本）')
  await expect(editor.getByRole('button', { name: '保存工作流设置', exact: true })).toBeDisabled()
  for (const [index, selection] of (['U30', 'U08', 'AUTO'] as const).entries()) {
    await choose(editor, selection)
    await save(editor)
    await expect(page.getByRole('dialog', { name: '工作流设置', exact: true })).toBeVisible()
    const preferredExecutionId = selection === 'AUTO' ? null : selection === 'U30' ? u30.id : u08.id
    expect(state.writes[index]).toEqual({
      modelId: initialPolicy.modelId, workflowId: initialPolicy.workflowId,
      enabled: initialPolicy.enabled, recommendationRank: initialPolicy.recommendationRank,
      displayBadge: initialPolicy.displayBadge, defaultDuration: initialPolicy.defaultDuration,
      defaultResolution: initialPolicy.defaultResolution, preferredExecutionId, expectedRevision: initialPolicy.revision + index,
    })
    editor = await returnToEditor(page)
    await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText(selection === 'AUTO' ? '自动选择（最低成本）' : selection)
  }
  expect(state.policyReads).toBeGreaterThanOrEqual(4)
  expect(state.otherWrites).toEqual([])
})

test('cancellation writes nothing and a failed save retains the selected workflow for retry', async ({ page }) => {
  const state = await setup(page)
  let editor = await openEditor(page)
  await choose(editor, 'U30')
  await editor.getByRole('button', { name: '返回工作流设置', exact: true }).click()
  expect(state.writes).toEqual([])
  editor = await returnToEditor(page)
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('自动选择（最低成本）')
  state.rejectSave = true
  await choose(editor, 'U30')
  await save(editor)
  await expect(editor.getByRole('alert')).toContainText('工作流设置保存暂时失败')
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('U30')
  expect(state.policy.preferredExecutionId).toBeNull()
  state.rejectSave = false
  await editor.getByRole('button', { name: '保存工作流设置', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '工作流设置', exact: true })).toBeVisible()
  expect(state.writes.map(value => value.preferredExecutionId)).toEqual([u30.id, u30.id])
  expect(state.writes.map(value => value.expectedRevision)).toEqual([4, 4])
  expect(state.otherWrites).toEqual([])
})

test('a revision conflict retains the draft choice until settings are explicitly reloaded', async ({ page }) => {
  const state = await setup(page)
  state.conflict = true
  let editor = await openEditor(page)
  await choose(editor, 'U30')
  await save(editor)
  await expect(editor.getByRole('alert')).toContainText('工作流设置已被其他管理员更新')
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('U30')
  await expect(editor.getByRole('button', { name: '保存工作流设置', exact: true })).toBeDisabled()
  await choose(editor, 'AUTO')
  await editor.getByRole('checkbox', { name: '我已确认此设置用于该模型与创作模式的后续新任务', exact: true }).check()
  await expect(editor.getByRole('button', { name: '保存工作流设置', exact: true })).toBeDisabled()
  await expect(editor.getByRole('status')).toContainText('请重新读取设置')
  expect(state.writes).toHaveLength(1)
  await editor.getByRole('button', { name: '重新读取设置', exact: true }).click()
  editor = page.getByRole('dialog', { name: '调整工作流', exact: true })
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('U08')
  await choose(editor, 'U30')
  await save(editor)
  await expect(page.getByRole('dialog', { name: '工作流设置', exact: true })).toBeVisible()
  expect(state.writes.map(value => value.expectedRevision)).toEqual([4, 5])
  expect(state.otherWrites).toEqual([])
})

test('workflow choices include all suppliers beyond a page and exclude other models, modes and unverified APIs', async ({ page }) => {
  const state = await setup(page)
  const editor = await openEditor(page)
  await editor.getByRole('combobox', { name: '工作流选择', exact: true }).click()
  await expect(page.getByRole('option', { name: /U08/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /U30.*另一家供应商|另一家供应商.*U30/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /U24.*当前不可用|当前不可用.*U24/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /文生执行|不属于H3的工作流|独立API执行/ })).toHaveCount(0)
  expect(state.offeringRequests.length).toBeGreaterThan(0)
  expect(state.offeringRequests.every(url => !url.searchParams.has('page') && !url.searchParams.has('pageSize') && !url.searchParams.has('supplierId'))).toBe(true)
  await page.keyboard.press('Escape')
  await choose(editor, 'U30')
  await expect(editor.getByText('minimax_h3_zm_u30', { exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
})

test('reloading waits for both reads, retains an unsaved selection on failure and only then applies a successful reload', async ({ page }) => {
  const state = await setup(page)
  let editor = await openEditor(page)
  await choose(editor, 'U30')
  state.policy = { ...state.policy, preferredExecutionId: u08.id, revision: 5 }
  const executions = gate()
  state.offeringGate = executions.ready
  state.rejectOfferings = true
  const policyResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/admin/model-configurations')
  try {
    await editor.getByRole('button', { name: '重新读取设置', exact: true }).click()
    await policyResponse
    await expect.poll(() => state.offeringRequests.length).toBe(2)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toBeDisabled()
    await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('U30')
    await expect(editor.locator('button[type="submit"]')).toBeDisabled()
    await expect(editor.getByRole('button', { name: '返回工作流设置', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(editor).toBeVisible()
    executions.release()
    await expect(editor.getByRole('alert')).toContainText('执行配置读取失败，请重试')
    await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toBeEnabled()
    await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('U30')
    state.offeringGate = null
    state.rejectOfferings = false
    await editor.getByRole('button', { name: '重新读取设置', exact: true }).click()
    editor = page.getByRole('dialog', { name: '调整工作流', exact: true })
    await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toBeEnabled()
    await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('U08')
    await expect(editor.getByRole('alert')).toHaveCount(0)
    expect(state.writes).toEqual([])
  } finally { executions.release() }
})

test('a missing fixed execution remains unavailable without silently switching the selection to AUTO', async ({ page }) => {
  const state = await setup(page, { preferredExecutionId: 'exec_removed' })
  const editor = await openEditor(page)
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).not.toContainText('自动选择（最低成本）')
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toContainText('原固定配置（当前不可用）')
  await expect(editor).toContainText(/不可用|已移除|不存在/)
  await choose(editor, 'AUTO')
  await save(editor)
  await expect(page.getByRole('dialog', { name: '工作流设置', exact: true })).toBeVisible()
  expect(state.writes[0].preferredExecutionId).toBeNull()
})

test('visual workflow selection keeps the code, scope confirmation and save action reachable', async ({ page }, info) => {
  const state = await setup(page)
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  const editor = await openEditor(page)
  await choose(editor, 'U30')
  await page.evaluate(() => document.fonts.ready)
  await expect(editor.getByText('minimax_h3_zm_u30', { exact: true })).toBeVisible()
  const body = editor.getByRole('region', { name: '工作流设置内容', exact: true })
  await body.evaluate(element => { element.scrollTop = 0 })
  await expect(body).toHaveJSProperty('scrollTop', 0)
  await expect(editor.getByRole('heading', { name: '调整工作流', exact: true })).toBeInViewport()
  await expect(editor.getByText('工作流选择', { exact: true })).toBeInViewport()
  await expect(editor.getByRole('combobox', { name: '工作流选择', exact: true })).toBeInViewport()
  const topScreenshot = info.outputPath('admin-workflow-selection-top.png')
  await editor.screenshot({ path: topScreenshot, animations: 'disabled' })
  await info.attach('admin-workflow-selection-top', { path: topScreenshot, contentType: 'image/png' })
  const saveButton = editor.getByRole('button', { name: '保存工作流设置', exact: true })
  await saveButton.scrollIntoViewIfNeeded()
  await expect(saveButton).toBeInViewport()
  expect(await editor.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await expect(editor).toHaveScreenshot('admin-workflow-selection.png', { animations: 'disabled' })
  expect(state.writes).toEqual([])
})

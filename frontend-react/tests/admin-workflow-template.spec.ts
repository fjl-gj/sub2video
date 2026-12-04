import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type { AdminOffering } from '../src/features/admin/contracts'

const u08: AdminOffering = {
  id: 'exec_u08', executionId: 'exec_u08', supplierId: 'sup_1', supplierName: 'AutoDL',
  modelId: 'model_h3', modelName: 'H3', carrierName: 'MiniMax', modeId: 'mode_multi', modeName: '多图生成视频',
  name: 'H3 多图参考生视频（U08）', executionType: 'workflow', apiModelCode: '', apiVersion: '',
  workflowCode: 'minimax_h3_zm_u08', upstreamWorkflowId: 'minimax_h3_zm_u08', adapterCode: 'autodl_h3_v1',
  enabled: true, healthStatus: 'healthy', quotaStatus: 'available', priority: 20,
  minDurationSec: 1, maxDurationSec: 15, resolutions: ['480P', '768P'], aspectRatios: ['16:9', '9:16'],
  minImages: 1, maxImages: 9, supportsGeneratedAudio: true,
}

async function setup(page: Page, firstMode = 'multi') {
  await mockApi(page, { portal: 'admin' })
  const state = { items: [u08], writes: [] as Record<string, unknown>[], otherWrites: [] as string[] }
  await page.route('**/api/v1/admin/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace('/api/v1', '')
    if (path === '/admin/offerings') {
      if (request.method() === 'GET') return route.fulfill({ json: { items: state.items, total: state.items.length, page: 1, pageSize: 20 } })
      expect(request.method()).toBe('POST')
      const body = request.postDataJSON() as Record<string, unknown>
      state.writes.push(body)
      const created = { ...u08, ...body, id: 'exec_new_u30', executionId: 'exec_new_u30' } as AdminOffering
      state.items = [...state.items, created]
      return route.fulfill({ status: 201, json: created })
    }
    if (path === '/admin/carriers') return route.fulfill({ json: {
      carriers: [{ id: 'carrier_minimax', code: 'minimax', name: 'MiniMax', enabled: true }],
      models: [{ id: 'model_h3', carrierId: 'carrier_minimax', code: 'h3', name: 'H3', enabled: true }],
    } })
    if (path === '/admin/creation-modes') {
      const multi = { id: 'mode_multi', code: 'multi_image_to_video', name: '多图生成视频', description: '', status: 'published', sortOrder: 1 }
      const text = { id: 'mode_text', code: 'text_to_video', name: '文生视频', description: '', status: 'published', sortOrder: 2 }
      return route.fulfill({ json: { items: firstMode === 'multi' ? [multi, text] : [text, multi] } })
    }
    if (request.method() !== 'GET') state.otherWrites.push(`${request.method()} ${path}`)
    return route.fallback()
  })
  await page.goto('/admin/suppliers')
  await page.getByRole('button', { name: '配置 AutoDL', exact: true }).click()
  await expect(page.getByRole('button', { name: `编辑执行 ${u08.name}`, exact: true })).toBeVisible()
  return state
}

async function openNew(page: Page) {
  await page.getByRole('button', { name: '新增执行配置', exact: true }).click()
  return page.getByRole('dialog', { name: '新增执行配置', exact: true })
}

test('the U30 template creates a separate disabled execution with verified capabilities and reads it back unchanged', async ({ page }, info) => {
  const state = await setup(page)
  const dialog = await openNew(page)
  await dialog.getByRole('combobox', { name: '工作流模板', exact: true }).click()
  await page.getByRole('option', { name: 'U30 多图参考（最高 960P）', exact: true }).click()
  await expect(dialog.getByLabel('执行名称', { exact: true })).toHaveValue('H3 多图参考生视频（U30）')
  await expect(dialog.getByLabel('供应商工作流编码', { exact: true })).toHaveValue('minimax_h3_zm_u30')
  await expect(dialog.getByRole('spinbutton', { name: '最小时长（秒）', exact: true })).toHaveValue('1')
  await expect(dialog.getByRole('spinbutton', { name: '最大时长（秒）', exact: true })).toHaveValue('15')
  await expect(dialog.getByLabel('分辨率', { exact: true })).toHaveValue(/480P.*768P.*960P/)
  await expect(dialog.getByLabel('画幅', { exact: true })).toHaveValue(/16:9.*9:16/)
  await expect(dialog.getByRole('spinbutton', { name: '最少参考图', exact: true })).toHaveValue('1')
  await expect(dialog.getByRole('spinbutton', { name: '最多参考图', exact: true })).toHaveValue('9')
  await expect(dialog.getByRole('checkbox', { name: '支持自动音频', exact: true })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: '启用执行配置', exact: true })).not.toBeChecked()
  await expect(dialog.getByRole('combobox', { name: '可用性配置', exact: true })).toContainText('待核对')
  const screenshot = info.outputPath('u30-template.png')
  await dialog.screenshot({ path: screenshot, animations: 'disabled' })
  await info.attach('u30-template', { path: screenshot, contentType: 'image/png' })
  await dialog.getByRole('checkbox', { name: '我已核对供应商工作流与上述能力，保存仅影响之后的新任务', exact: true }).check()
  await dialog.getByRole('button', { name: '保存执行配置', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(state.writes).toEqual([{
    supplierId: 'sup_1', modelId: 'model_h3', modeId: 'mode_multi', name: 'H3 多图参考生视频（U30）',
    executionType: 'workflow', apiModelCode: '', apiVersion: '', workflowCode: 'minimax_h3_zm_u30',
    upstreamWorkflowId: 'minimax_h3_zm_u30', adapterCode: 'autodl_h3_v1', enabled: false, healthStatus: 'unknown', priority: 100,
    minDurationSec: 1, maxDurationSec: 15, resolutions: ['480P', '768P', '960P'], aspectRatios: ['16:9', '9:16'],
    minImages: 1, maxImages: 9, supportsGeneratedAudio: true,
  }])
  await page.getByRole('button', { name: '编辑执行 H3 多图参考生视频（U30）', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑执行配置', exact: true })
  await expect(editor.getByLabel('供应商工作流编码', { exact: true })).toHaveValue('minimax_h3_zm_u30')
  await expect(editor.getByLabel('分辨率', { exact: true })).toHaveValue(/480P.*768P.*960P/)
  await expect(editor.getByRole('checkbox', { name: '启用执行配置', exact: true })).not.toBeChecked()
  await expect(editor.getByRole('combobox', { name: '工作流模板', exact: true })).toHaveCount(0)
  expect(state.otherWrites).toEqual([])
})

test('cancelling a U30 template does not create or enable a workflow', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openNew(page)
  await dialog.getByRole('combobox', { name: '工作流模板', exact: true }).click()
  await page.getByRole('option', { name: 'U30 多图参考（最高 960P）', exact: true }).click()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('button', { name: '编辑执行 H3 多图参考生视频（U30）', exact: true })).toHaveCount(0)
  expect(state.writes).toEqual([])
  expect(state.otherWrites).toEqual([])
})

test('a U30 multi-image template is not offered for a text mode or an existing execution', async ({ page }) => {
  const state = await setup(page, 'text')
  const dialog = await openNew(page)
  await expect(dialog.getByRole('combobox', { name: '创作模式', exact: true })).toContainText('文生视频')
  await expect(dialog.getByRole('combobox', { name: '工作流模板', exact: true })).toHaveCount(0)
  await expect(dialog.getByLabel('供应商工作流编码', { exact: true })).toBeEditable()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: `编辑执行 ${u08.name}`, exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑执行配置', exact: true })
  await expect(editor.getByLabel('供应商工作流编码', { exact: true })).toHaveValue(u08.workflowCode)
  await expect(editor.getByRole('combobox', { name: '工作流模板', exact: true })).toHaveCount(0)
  expect(state.writes).toEqual([])
})

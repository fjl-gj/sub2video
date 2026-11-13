import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

type Configuration = { revision: number; enabled: boolean; defaultMultiplier: number; modelOverrides: { modelId: string; multiplier: number }[] }
const initial: Configuration = { revision: 0, enabled: false, defaultMultiplier: 1.2, modelOverrides: [] }
const models = [{ id: 'model_h3', carrierId: 'carrier_minimax', code: 'h3', name: 'H3', enabled: true }, { id: 'model_hailuo', carrierId: 'carrier_minimax', code: 'hailuo', name: '海螺', enabled: true }]
const offering = { id: 'exec_text', executionId: 'exec_text', supplierId: 'sup_1', supplierName: 'AutoDL', modelId: 'model_h3', modelName: 'H3', carrierName: 'MiniMax', modeId: 'mode_text', modeName: '文生视频', name: 'H3 文生执行', executionType: 'workflow', apiModelCode: '', apiVersion: '', workflowCode: 'verified_workflow', upstreamWorkflowId: 'verified_workflow', adapterCode: 'autodl_h3_v1', enabled: true, healthStatus: 'healthy', priority: 20, minDurationSec: 1, maxDurationSec: 10, resolutions: ['768P'], aspectRatios: ['16:9'], minImages: 0, maxImages: 0, supportsGeneratedAudio: false }

async function setup(page: Page, config: Configuration = initial) {
  await mockApi(page)
  const state = { config: structuredClone(config), writes: [] as { path: string; body: Configuration }[], getError: false, putError: 0, conflict: false, ack: '', gate: null as Promise<void> | null, imageWrites: 0, peak: 0.0125, offpeak: 0.0065 }
  await page.route('**/api/v1/admin/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace('/api/v1', '')
    if (path.includes('image') && request.method() !== 'GET') state.imageWrites++
    if (path === '/admin/video-pricing') {
      if (request.method() === 'GET') return state.getError ? route.fulfill({ status: 503, json: { message: '视频定价读取失败' } }) : route.fulfill({ json: state.config })
      expect(request.method()).toBe('PUT')
      const body = request.postDataJSON() as Configuration
      state.writes.push({ path, body })
      if (state.gate) await state.gate
      if (state.putError) return route.fulfill({ status: state.putError, json: { code: 'FORBIDDEN', message: '当前账号没有定价权限' } })
      if (state.conflict) { state.conflict = false; state.config = { revision: body.revision + 1, enabled: true, defaultMultiplier: 1.8, modelOverrides: [{ modelId: 'model_h3', multiplier: 2.1 }] }; return route.fulfill({ status: 409, json: { code: 'PRICE_CONFIG_CHANGED', message: '视频定价已被更新' } }) }
      state.config = { ...body, revision: body.revision + 1 }
      if (state.ack === 'missing') return route.fulfill({ json: {} })
      if (state.ack === 'mismatch') return route.fulfill({ json: { ...state.config, enabled: !body.enabled } })
      if (state.ack === 'stale') return route.fulfill({ json: { ...state.config, revision: body.revision } })
      if (state.ack === 'reordered') return route.fulfill({ json: { ...state.config, modelOverrides: [...state.config.modelOverrides].reverse().map(item => ({ multiplier: item.multiplier, modelId: item.modelId })) } })
      return route.fulfill({ json: state.config })
    }
    const list = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 100 })
    if (path === '/admin/carriers') return route.fulfill({ json: { carriers: [{ id: 'carrier_minimax', code: 'minimax', name: 'MiniMax', enabled: true }], models } })
    if (path === '/admin/offerings') return route.fulfill({ json: list([offering, { ...offering, id: 'exec_first', executionId: 'exec_first', modeId: 'mode_first', modeName: '首尾帧', name: 'H3 首尾执行' }, { ...offering, id: 'exec_multi', executionId: 'exec_multi', modeId: 'mode_multi', modeName: '多图参考', name: 'H3 多图执行' }]) })
    if (path === '/admin/creation-modes') return route.fulfill({ json: { items: [{ id: 'mode_text', code: 'text_to_video', name: '文生视频', status: 'published', sortOrder: 1 }] } })
    if (path === '/admin/supplier-costs') return route.fulfill({ json: list([{ id: 'cost_1', executionId: offering.id, resolution: '768P', generateAudio: false, peakPerSecond: state.peak, offpeakPerSecond: state.offpeak, currency: 'CNY', status: 'active' }]) })
    if (path === '/admin/retail-pricing') return route.fulfill({ json: list([{ id: 'old_price', modeId: 'mode_text', modeName: '文生视频', resolution: '768P', generateAudio: false, name: '原售价', pricePerSecond: 0.03, status: 'active' }]) })
    return route.fallback()
  })
  await page.goto('/admin/suppliers')
  return state
}
async function openPricing(page: Page) {
  await page.getByRole('button', { name: '视频定价', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '视频定价', exact: true })
  await expect(dialog.getByRole('spinbutton', { name: '默认倍率', exact: true })).toBeVisible()
  return dialog
}
async function openCost(page: Page) {
  await page.getByRole('button', { name: '配置 AutoDL', exact: true }).click()
  await page.getByRole('button', { name: '采购成本 H3 文生执行', exact: true }).click()
  return page.getByRole('dialog', { name: '采购成本', exact: true })
}

test('unconfigured video pricing shows the confirmed 1.2 default and one override per real model', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openPricing(page)
  await expect(dialog.getByRole('switch', { name: '启用成本倍率定价', exact: true })).not.toBeChecked()
  await expect(dialog.getByRole('spinbutton', { name: '默认倍率', exact: true })).toHaveValue('1.2')
  await expect(dialog.getByRole('spinbutton')).toHaveCount(3)
  await expect(dialog.getByRole('spinbutton', { name: 'H3 模型倍率', exact: true })).toHaveValue('')
  await expect(dialog.getByText('继承默认 1.2×', { exact: true })).toHaveCount(2)
  expect(state.writes).toHaveLength(0)
});

test('saving uses a whole revisioned configuration and model IDs without changing image pricing', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openPricing(page)
  await dialog.getByRole('switch', { name: '启用成本倍率定价', exact: true }).check()
  await dialog.getByRole('spinbutton', { name: '默认倍率', exact: true }).fill('1.2345')
  await dialog.getByRole('spinbutton', { name: 'H3 模型倍率', exact: true }).fill('1.5')
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(state.writes).toEqual([{ path: '/admin/video-pricing', body: { revision: 0, enabled: true, defaultMultiplier: 1.2345, modelOverrides: [{ modelId: 'model_h3', multiplier: 1.5 }] } }])
  expect(state.imageWrites).toBe(0)
});

test('clearing an override inherits the global multiplier and removes the stored model override', async ({ page }) => {
  const state = await setup(page, { revision: 4, enabled: true, defaultMultiplier: 1.2, modelOverrides: [{ modelId: 'model_h3', multiplier: 2 }] })
  const dialog = await openPricing(page)
  await expect(dialog.getByText('模型覆盖 2×', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '清空 H3 的模型覆盖', exact: true }).click()
  await expect(dialog.getByText('继承默认 1.2×', { exact: true })).toHaveCount(2)
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(state.writes[0].body).toEqual({ revision: 4, enabled: true, defaultMultiplier: 1.2, modelOverrides: [] })
});

test('enabled pricing has no daily control that can fall back to legacy fixed prices', async ({ page }) => {
  const state = await setup(page, { ...initial, revision: 2, enabled: true })
  const dialog = await openPricing(page)
  await expect(dialog.getByText('成本倍率定价已启用', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('switch', { name: '启用成本倍率定价', exact: true })).toHaveCount(0)
  await dialog.getByRole('spinbutton', { name: '默认倍率', exact: true }).fill('1.3')
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(state.writes[0].body.enabled).toBe(true)
});

test('default and model multipliers enforce 1 to 100 and four decimals', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openPricing(page)
  const save = dialog.getByRole('button', { name: '保存视频定价', exact: true })
  for (const label of ['默认倍率', 'H3 模型倍率']) {
    const input = dialog.getByRole('spinbutton', { name: label, exact: true })
    for (const value of ['0.9999', '100.0001', '1.23456', '-1']) { await input.fill(value); await expect(input).toHaveAttribute('aria-invalid', 'true'); await expect(save).toBeDisabled() }
    await input.fill(label === '默认倍率' ? '1' : '100')
    await expect(save).toBeEnabled()
  }
  expect(state.writes).toHaveLength(0)
});

test('a pricing conflict requires explicitly reloading the new revision before another save', async ({ page }) => {
  const state = await setup(page)
  state.conflict = true
  const dialog = await openPricing(page)
  await dialog.getByRole('spinbutton', { name: '默认倍率', exact: true }).fill('1.4')
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('配置已被其他管理员更新')
  await expect(dialog.getByRole('button', { name: '保存视频定价', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('spinbutton', { name: '默认倍率', exact: true })).toHaveValue('1.4')
  await dialog.getByRole('button', { name: '重新读取', exact: true }).click()
  await expect(dialog.getByRole('spinbutton', { name: '默认倍率', exact: true })).toHaveValue('1.8')
  await expect(dialog.getByRole('spinbutton', { name: 'H3 模型倍率', exact: true })).toHaveValue('2.1')
  await dialog.getByRole('spinbutton', { name: 'H3 模型倍率', exact: true }).fill('2.2')
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(state.writes.map(item => item.body.revision)).toEqual([0, 1])
});

test('permission failures keep entered values and do not claim a successful save', async ({ page }) => {
  const state = await setup(page)
  state.putError = 403
  const dialog = await openPricing(page)
  await dialog.getByRole('spinbutton', { name: 'H3 模型倍率', exact: true }).fill('1.7')
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('当前账号没有定价权限')
  await expect(dialog.getByRole('spinbutton', { name: 'H3 模型倍率', exact: true })).toHaveValue('1.7')
  await expect(page.getByText('视频定价已保存', { exact: true })).toHaveCount(0)
});

for (const ack of ['missing', 'mismatch', 'stale']) test(`a ${ack} acknowledgement cannot fabricate a successful save`, async ({ page }) => {
  const state = await setup(page)
  state.ack = ack
  const dialog = await openPricing(page)
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText(/无效|未能确认/)
  await expect(page.getByText('视频定价已保存', { exact: true })).toHaveCount(0)
});

test('valid acknowledgement order does not depend on JSON field or override array order', async ({ page }) => {
  const state = await setup(page)
  state.ack = 'reordered'
  const dialog = await openPricing(page)
  await dialog.getByRole('spinbutton', { name: 'H3 模型倍率', exact: true }).fill('1.5')
  await dialog.getByRole('spinbutton', { name: '海螺 模型倍率', exact: true }).fill('2')
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByText('视频定价已保存', { exact: true })).toBeVisible()
});

test('a pending save locks its inputs, close action and duplicate submission', async ({ page }) => {
  const state = await setup(page)
  let release!: () => void
  state.gate = new Promise<void>(resolve => { release = resolve })
  const dialog = await openPricing(page)
  await dialog.getByRole('button', { name: '保存视频定价', exact: true }).click()
  await expect.poll(() => state.writes.length).toBe(1)
  await expect(dialog.getByRole('spinbutton', { name: '默认倍率', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Enter')
  expect(state.writes).toHaveLength(1)
  release()
  await expect(dialog).not.toBeVisible()
});

test('a failed read can be retried without exposing an editable fallback configuration', async ({ page }) => {
  const state = await setup(page)
  state.getError = true
  await page.getByRole('button', { name: '视频定价', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '视频定价', exact: true })
  await expect(dialog).toContainText('视频定价读取失败')
  await expect(dialog.getByRole('button', { name: '保存视频定价', exact: true })).toHaveCount(0)
  state.getError = false
  await dialog.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(dialog.getByRole('spinbutton', { name: '默认倍率', exact: true })).toHaveValue('1.2')
  expect(state.writes).toHaveLength(0)
});

test('supplier cost previews preserve peak and offpeak and show four-decimal units and five-second totals', async ({ page }) => {
  await setup(page, { ...initial, enabled: true })
  const dialog = await openCost(page)
  await expect(dialog).toContainText('继承默认 1.2×')
  await expect(dialog).toContainText('高峰 ¥0.0150/秒 · 低峰 ¥0.0078/秒')
  await expect(dialog).toContainText('5秒示例：高峰 ¥0.08 · 低峰 ¥0.04')
  await dialog.getByRole('button', { name: '编辑成本 768P', exact: true }).click()
  await dialog.getByRole('spinbutton', { name: '高峰成本（元/秒）', exact: true }).fill('0.02')
  await expect(dialog).toContainText('高峰 ¥0.0240/秒')
});

test('a model override applies across its supplier workflows and disabled pricing remains clearly a preview', async ({ page }) => {
  await setup(page, { ...initial, modelOverrides: [{ modelId: 'model_h3', multiplier: 2 }] })
  const dialog = await openCost(page)
  await expect(dialog).toContainText('模型覆盖 2× · 未启用，仅预览')
  await expect(dialog).toContainText('高峰 ¥0.0250/秒 · 低峰 ¥0.0130/秒')
});

test('large legal costs use exact integer rounding without an amount-dependent epsilon', async ({ page }) => {
  const state = await setup(page, { ...initial, enabled: true, defaultMultiplier: 100 })
  state.peak = 99999999.9999
  const dialog = await openCost(page)
  await expect(dialog).toContainText('高峰 ¥9999999999.9900/秒')
  await expect(dialog).toContainText('5秒示例：高峰 ¥49999999999.95')
});

test('enabled dynamic pricing makes legacy customer prices read-only while keeping workflow controls', async ({ page }) => {
  const state = await setup(page, { ...initial, enabled: true })
  await page.getByRole('button', { name: '平台配置', exact: true }).click()
  await page.getByRole('tab', { name: '模式与售价', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '平台生成配置', exact: true })
  await expect(dialog.getByRole('heading', { name: '历史客户售价', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '添加售价', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /编辑售价/ })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '调整模式 文生视频', exact: true })).toBeVisible()
  expect(state.writes).toHaveLength(0)
});

for (const surface of ['settings', 'cost'] as const) test(`visual video pricing ${surface}`, async ({ page }) => {
  await setup(page, { ...initial, enabled: true, modelOverrides: [{ modelId: 'model_h3', multiplier: 1.5 }] })
  if (surface === 'settings') await openPricing(page)
  else { const dialog = await openCost(page); await dialog.getByRole('button', { name: '编辑成本 768P', exact: true }).click(); await expect(dialog).toContainText('模型覆盖 1.5×') }
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await expect(page).toHaveScreenshot(`admin-video-pricing-${surface}.png`, { fullPage: true, animations: 'disabled' })
});

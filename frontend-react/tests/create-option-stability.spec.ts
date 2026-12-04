import { expect, test, type Page } from '@playwright/test'
import { fillPrompt, mockApi } from './fixtures'
import type { Options } from '../src/features/create/types'

const oldOptions: Options = {
  durations: [5, 6, 10], resolutions: ['480p', '768p'], aspectRatios: ['16:9', '9:16'],
  supportsGeneratedAudio: false, minImages: 0, maxImages: 0, maxReferenceAudios: 0,
  defaultDuration: 6, defaultResolution: '768p',
}
const newOptions: Options = {
  durations: [8], resolutions: ['1080p'], aspectRatios: ['9:16'],
  supportsGeneratedAudio: false, minImages: 0, maxImages: 0, maxReferenceAudios: 0,
  defaultDuration: 8, defaultResolution: '1080p',
}

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

async function catalog(page: Page) {
  await mockApi(page)
  await page.route('**/api/v1/client/create/catalog', route => route.fulfill({ json: {
    modes: [{ id: 'mode_text', inputType: 'text', name: '文生视频', description: '', enabled: true }],
    carriers: [{ id: 'carrier_minimax', name: 'MiniMax' }],
    models: ['H3', 'H4'].map(name => ({ id: `model_${name.toLowerCase()}`, carrierId: 'carrier_minimax', name, description: '视频模型', inputTypes: ['text'] })),
  } }))
}

async function selectModel(page: Page, name: 'H3' | 'H4') {
  await page.getByRole('combobox', { name: '模型', exact: true }).click()
  await page.getByRole('option', { name: `MiniMax / ${name}`, exact: true }).click()
}

async function settled(page: Page) {
  // Phone settings make the retained composer inert while the dialog is open.
  await expect(page.getByRole('button', { name: '创作偏好', exact: true, includeHidden: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: '创作偏好', exact: true, includeHidden: true })).toContainText('6 秒')
}

test('a delayed model change retains preference values and DOM without moving the page or using the previous quote', async ({ page }) => {
  await catalog(page)
  const response = gate()
  let requested = false
  let documents = 0
  const estimates: Record<string, unknown>[] = []
  let paidWrites = 0
  page.on('request', request => {
    if (request.resourceType() === 'document') documents++
    if (request.method() === 'POST' && /^\/api\/v1\/client\/(uploads|tasks)\/?$/.test(new URL(request.url()).pathname)) paidWrites++
  })
  await page.route('**/api/v1/client/create/options?*', async route => {
    if (new URL(route.request().url()).searchParams.get('modelId') === 'model_h4') {
      requested = true
      await response.ready
      return route.fulfill({ json: newOptions })
    }
    return route.fulfill({ json: oldOptions })
  })
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates.push(route.request().postDataJSON())
    return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h4', name: 'H4' } }, billing: { estimatedTotal: .24, pricePerSecond: .03, currency: 'CNY' } } })
  })
  try {
    await page.goto('/app/create')
    await fillPrompt(page, '画面描述', '模型切换期间保留这段提示词')
    const preferences = page.getByRole('button', { name: '创作偏好', exact: true, includeHidden: true })
    await settled(page)
    await preferences.click()
    await selectModel(page, 'H3')
    await settled(page)
    await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
    await preferences.click()
    await page.evaluate(() => document.fonts.ready)
    const panel = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
    await panel.evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined)))
    })
    const before = await panel.boundingBox()
    const opacity = await panel.locator('#model, #duration, #ratio, #resolution').evaluateAll(controls => controls.map(control => getComputedStyle(control).opacity))
    const workspaceScroll = await page.locator('.workspace-scroll').evaluate(element => element.scrollTop)
    await page.evaluate(() => {
      Reflect.set(window, 'stablePreferences', document.querySelector('.creation-preferences'))
      Reflect.set(window, 'stableDuration', document.querySelector('#duration'))
      Reflect.set(window, 'stableComposer', document.querySelector('.creation-composer'))
      Reflect.set(window, 'stableWorkspace', document.querySelector('.workspace-shell'))
    })
    await selectModel(page, 'H4')
    await expect.poll(() => requested).toBe(true)
    await expect(panel).toBeVisible()
    await expect(page.getByRole('combobox', { name: '时长', exact: true })).toContainText('6 秒')
    await expect(page.getByRole('combobox', { name: '分辨率', exact: true })).toContainText('768P')
    await expect(page.getByRole('combobox', { name: '画面比例', exact: true })).toContainText('16:9')
    await expect(preferences).toContainText('6 秒')
    expect(await panel.locator('#model, #duration, #ratio, #resolution').evaluateAll(controls => controls.map(control => getComputedStyle(control).opacity))).toEqual(opacity)
    const durationControl = page.getByRole('combobox', { name: '时长', exact: true })
    await expect(durationControl).toHaveAttribute('aria-disabled', 'true')
    await durationControl.click({ force: true })
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await durationControl.focus()
    await durationControl.press('ArrowDown')
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await durationControl.press('Enter')
    await expect(page.getByRole('listbox')).toHaveCount(0)
    const modelControl = page.getByRole('combobox', { name: '模型', exact: true })
    await expect(modelControl).toBeEnabled()
    await modelControl.click()
    await expect(page.getByRole('option', { name: 'MiniMax / H3', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toBeVisible()
    await expect(page.getByRole('button', { name: '预估费用', exact: true, includeHidden: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '生成视频', exact: true, includeHidden: true })).toBeDisabled()
    expect(estimates).toHaveLength(1)
    expect(documents).toBe(1)
    expect(await page.evaluate(() => [
      Reflect.get(window, 'stablePreferences') === document.querySelector('.creation-preferences'),
      Reflect.get(window, 'stableDuration') === document.querySelector('#duration'),
      Reflect.get(window, 'stableComposer') === document.querySelector('.creation-composer'),
      Reflect.get(window, 'stableWorkspace') === document.querySelector('.workspace-shell'),
    ])).toEqual([true, true, true, true])
    const during = await panel.boundingBox()
    expect(during!.x).toBeCloseTo(before!.x, 1)
    expect(during!.y).toBeCloseTo(before!.y, 1)
    expect(during!.width).toBeCloseTo(before!.width, 1)
    expect(during!.height).toBeCloseTo(before!.height, 1)
    expect(await page.locator('.workspace-scroll').evaluate(element => element.scrollTop)).toBe(workspaceScroll)
    response.release()
    await expect(page.getByRole('combobox', { name: '时长', exact: true })).toContainText('8 秒')
    await expect(page.getByRole('combobox', { name: '分辨率', exact: true })).toContainText('1080P')
    await expect(page.getByRole('combobox', { name: '画面比例', exact: true })).toContainText('9:16')
    await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect.poll(() => estimates.length).toBe(2)
    expect(estimates[1]).toMatchObject({ modelId: 'model_h4', durationSec: 8, resolution: '1080p', aspectRatio: '9:16' })
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
    expect(paidWrites).toBe(0)
  } finally { response.release() }
})

test('a late response from a model left during loading cannot replace the returned model or its estimate parameters', async ({ page }) => {
  await catalog(page)
  const response = gate()
  let requested = false
  let finished = false
  const estimates: Record<string, unknown>[] = []
  await page.route('**/api/v1/client/create/options?*', async route => {
    if (new URL(route.request().url()).searchParams.get('modelId') !== 'model_h4') return route.fulfill({ json: oldOptions })
    requested = true
    await response.ready
    await route.fulfill({ json: newOptions })
    finished = true
  })
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates.push(route.request().postDataJSON())
    return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } }, billing: { estimatedTotal: .18, pricePerSecond: .03, currency: 'CNY' } } })
  })
  try {
    await page.goto('/app/create')
    await fillPrompt(page, '画面描述', '快速回切后只使用最终模型参数')
    await settled(page)
    await page.getByRole('button', { name: '创作偏好', exact: true }).click()
    await selectModel(page, 'H3')
    await settled(page)
    await selectModel(page, 'H4')
    await expect.poll(() => requested).toBe(true)
    await expect(page.getByRole('button', { name: '预估费用', exact: true, includeHidden: true })).toBeDisabled()
    await selectModel(page, 'H3')
    await expect(page.getByRole('combobox', { name: '模型', exact: true })).toContainText('H3')
    await expect(page.getByRole('combobox', { name: '时长', exact: true })).toContainText('6 秒')
    response.release()
    await expect.poll(() => finished).toBe(true)
    await expect(page.getByRole('combobox', { name: '模型', exact: true })).toContainText('H3')
    await expect(page.getByRole('combobox', { name: '时长', exact: true })).toContainText('6 秒')
    await expect(page.getByRole('combobox', { name: '分辨率', exact: true })).toContainText('768P')
    await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect.poll(() => estimates.length).toBe(1)
    expect(estimates[0]).toMatchObject({ modelId: 'model_h3', durationSec: 6, resolution: '768p', aspectRatio: '16:9' })
  } finally { response.release() }
})

test('a failed model-options request cannot quote with retained settings and retry applies only the selected model', async ({ page }) => {
  await catalog(page)
  let fail = true
  const estimates: Record<string, unknown>[] = []
  await page.route('**/api/v1/client/create/options?*', route => {
    if (new URL(route.request().url()).searchParams.get('modelId') !== 'model_h4') return route.fulfill({ json: oldOptions })
    return fail ? route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: '所选模型参数暂不可用' } }) : route.fulfill({ json: newOptions })
  })
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates.push(route.request().postDataJSON())
    return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h4', name: 'H4' } }, billing: { estimatedTotal: .24, pricePerSecond: .03, currency: 'CNY' } } })
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '错误后重新读取所选模型参数')
  await settled(page)
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  await selectModel(page, 'H4')
  await expect(page.getByText('所选模型参数暂不可用', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '预估费用', exact: true, includeHidden: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '生成视频', exact: true, includeHidden: true })).toBeDisabled()
  expect(estimates).toEqual([])
  fail = false
  await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('8 秒')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect.poll(() => estimates.length).toBe(1)
  expect(estimates[0]).toMatchObject({ modelId: 'model_h4', durationSec: 8, resolution: '1080p', aspectRatio: '9:16' })
})

test('a model-options failure retains the most recently displayed model settings rather than the first cached defaults', async ({ page }) => {
  await catalog(page)
  await page.route('**/api/v1/client/create/options?*', route => {
    const model = new URL(route.request().url()).searchParams.get('modelId')
    if (model === 'model_h4') return route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: '所选模型参数暂不可用' } })
    return route.fulfill({ json: model === 'model_h3' ? newOptions : oldOptions })
  })
  await page.goto('/app/create')
  await settled(page)
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  await selectModel(page, 'H3')
  await expect(page.getByRole('combobox', { name: '时长', exact: true })).toContainText('8 秒')
  await expect(page.getByRole('combobox', { name: '分辨率', exact: true })).toContainText('1080P')
  await expect(page.getByRole('combobox', { name: '画面比例', exact: true })).toContainText('9:16')
  await selectModel(page, 'H4')
  await expect(page.getByText('所选模型参数暂不可用', { exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '时长', exact: true })).toContainText('8 秒')
  await expect(page.getByRole('combobox', { name: '分辨率', exact: true })).toContainText('1080P')
  await expect(page.getByRole('combobox', { name: '画面比例', exact: true })).toContainText('9:16')
  await expect(page.getByRole('button', { name: '预估费用', exact: true, includeHidden: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '生成视频', exact: true, includeHidden: true })).toBeDisabled()
})

import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { Options } from '../src/features/create/types'
import { mockApi } from './fixtures'

test.use({ reducedMotion: 'no-preference' })

const textOptions: Options = {
  durations: [6, 10], resolutions: ['480p', '768p'], aspectRatios: ['16:9', '1:1'],
  supportsGeneratedAudio: false, minImages: 0, maxImages: 0, maxReferenceAudios: 0, defaultDuration: 6, defaultResolution: '768p',
}
const firstOptions: Options = {
  durations: [8], resolutions: ['1080p'], aspectRatios: ['9:16'],
  supportsGeneratedAudio: false, minImages: 2, maxImages: 2, maxReferenceAudios: 0, defaultDuration: 8, defaultResolution: '1080p',
}
const multiOptions: Options = {
  durations: [12], resolutions: ['720p'], aspectRatios: ['1:1'],
  supportsGeneratedAudio: false, minImages: 1, maxImages: 4, maxReferenceAudios: 0, defaultDuration: 12, defaultResolution: '720p',
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const picture = (name: string) => ({ name, mimeType: 'image/png', buffer: png })

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

async function optionsFixture(page: Page) {
  await mockApi(page)
  const first = gate()
  const multi = gate()
  const requested = new Set<string>()
  const returned = new Set<string>()
  const estimates: Record<string, unknown>[] = []
  const writes: string[] = []
  let failFirst = false
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST' && /^\/api\/v1\/client\/(uploads|tasks)\/?$/.test(path)) writes.push(path)
  })
  await page.route('**/api/v1/client/create/options?*', async route => {
    const mode = new URL(route.request().url()).searchParams.get('modeId') || ''
    requested.add(mode)
    if (mode === 'mode_first_last') await first.ready
    if (mode === 'mode_multi') await multi.ready
    await route.fulfill(mode === 'mode_first_last' && failFirst
      ? { status: 503, json: { code: 'UNAVAILABLE', message: '首尾帧参数暂不可用' } }
      : { json: mode === 'mode_first_last' ? firstOptions : mode === 'mode_multi' ? multiOptions : textOptions })
    returned.add(mode)
  })
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates.push(route.request().postDataJSON())
    return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } }, billing: { estimatedTotal: .24, pricePerSecond: .03, currency: 'CNY' } } })
  })
  return { first, multi, requested, returned, estimates, writes, failFirst: (value: boolean) => { failFirst = value }, release: () => { first.release(); multi.release() } }
}

async function frames(page: Page, count = 3) {
  await page.evaluate(count => new Promise<void>(resolve => {
    const next = () => { if (--count <= 0) resolve(); else requestAnimationFrame(next) }
    requestAnimationFrame(next)
  }), count)
}

async function selectedParameters(page: Page) {
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  for (const [name, option] of [['时长', '10 秒'], ['分辨率', '480P'], ['画面比例', '1:1 · 方形']] as const) {
    await page.getByRole('combobox', { name, exact: true }).click()
    await page.getByRole('option', { name: option, exact: true }).click()
  }
  await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '创作偏好设置', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('10 秒')
}

type Box = { x: number; y: number; width: number; height: number }
type FrameSample = { phase: string; at: number; boxes: Record<string, Box>; scroll: number; summary: string; opacity: string; sameDom: boolean; busy: string | null }

async function startProbe(page: Page) {
  await page.evaluate(() => {
    const selectors: Record<string, string> = { composer: '.creation-composer', templates: '.prompt-templates', modes: '.creation-modes', preferences: '.creation-composer-toolbar [aria-label="创作偏好"]' }
    const nodes = Object.fromEntries(Object.entries(selectors).map(([name, selector]) => [name, document.querySelector(selector)!]))
    const state: { running: boolean; phase: string; samples: unknown[] } = { running: true, phase: 'before', samples: [] }
    const tick = () => {
      if (!state.running) return
      const boxes = Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect()
        return [name, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }]
      }))
      const preferences = document.querySelector(selectors.preferences)!
      state.samples.push({ phase: state.phase, at: performance.now(), boxes, scroll: document.querySelector('.workspace-scroll')!.scrollTop, summary: preferences.textContent || '', opacity: getComputedStyle(preferences).opacity, sameDom: Object.entries(selectors).every(([name, selector]) => document.querySelector(selector) === nodes[name]), busy: document.querySelector('.creation-composer')!.getAttribute('aria-busy') })
      requestAnimationFrame(tick)
    }
    Reflect.set(window, 'modeFrameProbe', state)
    tick()
  })
}

async function samples(page: Page, stop = false): Promise<FrameSample[]> {
  return page.evaluate(stop => {
    const state = Reflect.get(window, 'modeFrameProbe') as { running: boolean; samples: FrameSample[] } | undefined
    if (!state) return []
    if (stop) state.running = false
    return state.samples
  }, stop)
}

async function phase(page: Page, value: string) {
  await page.evaluate(value => { (Reflect.get(window, 'modeFrameProbe') as { phase: string }).phase = value }, value)
}

function assertStable(measured: FrameSample[]) {
  expect(measured.length).toBeGreaterThan(2)
  const baseline = measured[0]
  for (const name of Object.keys(baseline.boxes)) {
    for (const dimension of ['x', 'y', 'width', 'height'] as const) {
      const movement = Math.max(...measured.map(sample => Math.abs(sample.boxes[name][dimension] - baseline.boxes[name][dimension])))
      expect(movement, `${name}.${dimension} moved during pointer-down, pending or response frames`).toBeLessThanOrEqual(.5)
    }
  }
  expect(measured.every(sample => sample.sameDom)).toBe(true)
  expect(measured.every(sample => sample.scroll === baseline.scroll)).toBe(true)
  expect(measured.every(sample => sample.opacity === baseline.opacity)).toBe(true)
}

async function attachProbe(page: Page, testInfo: TestInfo) {
  const measured = await samples(page, true)
  if (measured.length) await testInfo.attach('mode-transition-frames', { body: Buffer.from(JSON.stringify(measured, null, 2)), contentType: 'application/json' })
  return measured
}

test('cold mode clicks keep every pointer, pending and settled frame stable while retaining selected parameters and invalidating the quote', async ({ page }, testInfo) => {
  const fixture = await optionsFixture(page)
  try {
    await page.goto('/app/create')
    await page.getByLabel('画面描述', { exact: true }).fill('模式切换全过程验证')
    await selectedParameters(page)
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
    const tab = page.getByRole('tab', { name: '首尾帧', exact: true })
    await tab.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    await frames(page)
    const origin = await page.evaluate(() => performance.timeOrigin)
    await startProbe(page)
    const box = (await tab.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await phase(page, 'pointer-down')
    await page.mouse.down()
    await frames(page)
    await page.mouse.up()
    await expect.poll(() => fixture.requested.has('mode_first_last')).toBe(true)
    await phase(page, 'pending')
    await frames(page, 5)
    assertStable(await samples(page))
    const preferences = page.getByRole('button', { name: '创作偏好', exact: true })
    await expect(preferences).toBeEnabled()
    for (const value of ['10 秒', '480P', '1:1']) await expect(preferences).toContainText(value)
    await expect(page.getByRole('button', { name: '预估费用', exact: true, includeHidden: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '生成视频', exact: true, includeHidden: true })).toBeDisabled()
    expect(fixture.estimates).toHaveLength(1)
    await page.getByLabel('首帧图片', { exact: true }).setInputFiles(picture('first.png'))
    await page.getByLabel('尾帧图片', { exact: true }).setInputFiles(picture('last.png'))
    await frames(page)
    await phase(page, 'response')
    fixture.first.release()
    await expect(preferences).toContainText('8 秒')
    await expect(preferences).toContainText('1080P')
    await expect(preferences).toContainText('9:16')
    await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
    await phase(page, 'settled')
    await frames(page, 5)
    const measured = await samples(page, true)
    assertStable(measured)
    const pending = measured.filter(sample => sample.phase === 'pointer-down' || sample.phase === 'pending')
    expect(pending.length).toBeGreaterThan(2)
    expect(pending.every(sample => ['10 秒', '480P', '1:1'].every(value => sample.summary.includes(value)))).toBe(true)
    expect(measured.some(sample => sample.busy === 'true')).toBe(true)
    expect(measured.some(sample => sample.busy === 'false')).toBe(true)
    expect(fixture.estimates[1]).toMatchObject({ modeId: 'mode_first_last', durationSec: 8, resolution: '1080p', aspectRatio: '9:16' })
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin)
    expect(fixture.writes).toEqual([])
  } finally { fixture.release(); await attachProbe(page, testInfo) }
})

test('a second cold mode and late responses cannot replace the final returned mode or quote parameters', async ({ page }, testInfo) => {
  const fixture = await optionsFixture(page)
  try {
    await page.goto('/app/create')
    await page.getByLabel('画面描述', { exact: true }).fill('快速回切只采用最终模式参数')
    await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
    await page.evaluate(() => document.fonts.ready)
    await page.getByRole('tab', { name: '首尾帧', exact: true }).scrollIntoViewIfNeeded()
    await frames(page)
    await startProbe(page)
    await page.getByRole('tab', { name: '首尾帧', exact: true }).click()
    await expect.poll(() => fixture.requested.has('mode_first_last')).toBe(true)
    await frames(page)
    await page.getByRole('tab', { name: '多图参考', exact: true }).click()
    await expect.poll(() => fixture.requested.has('mode_multi')).toBe(true)
    await frames(page)
    await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
    await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
    await page.getByRole('tab', { name: '文生视频', exact: true }).click()
    await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
    fixture.release()
    await expect.poll(() => fixture.returned.has('mode_first_last') && fixture.returned.has('mode_multi')).toBe(true)
    await frames(page, 5)
    await expect(page.getByRole('tab', { name: '文生视频', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
    const measured = await samples(page, true)
    assertStable(measured)
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect.poll(() => fixture.estimates.length).toBe(1)
    expect(fixture.estimates[0]).toMatchObject({ modeId: 'mode_text', durationSec: 6, resolution: '768p', aspectRatio: '16:9' })
    expect(fixture.writes).toEqual([])
  } finally { fixture.release(); await attachProbe(page, testInfo) }
})

test('a failed cold mode keeps the last displayed selection read-only until a successful retry supplies legal values', async ({ page }) => {
  const fixture = await optionsFixture(page)
  fixture.failFirst(true)
  try {
    await page.goto('/app/create')
    await page.getByLabel('画面描述', { exact: true }).fill('失败重试不能使用旧模式参数')
    await selectedParameters(page)
    await page.getByRole('tab', { name: '首尾帧', exact: true }).click()
    await expect.poll(() => fixture.requested.has('mode_first_last')).toBe(true)
    fixture.first.release()
    await expect(page.getByText('首尾帧参数暂不可用', { exact: true })).toBeVisible()
    const preferences = page.getByRole('button', { name: '创作偏好', exact: true })
    await expect(preferences).toBeEnabled()
    await preferences.click()
    for (const [name, value] of [['时长', '10 秒'], ['分辨率', '480P'], ['画面比例', '1:1']] as const) {
      const control = page.getByRole('combobox', { name, exact: true })
      await expect(control).toContainText(value)
      await expect(control).toHaveAttribute('aria-disabled', 'true')
      await expect(control).toHaveCSS('opacity', '1')
    }
    await expect(page.getByRole('button', { name: '预估费用', exact: true, includeHidden: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '生成视频', exact: true, includeHidden: true })).toBeDisabled()
    expect(fixture.estimates).toEqual([])
    await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
    fixture.failFirst(false)
    await page.getByRole('button', { name: '重新加载', exact: true }).click()
    await expect(preferences).toContainText('8 秒')
    await page.getByLabel('首帧图片', { exact: true }).setInputFiles(picture('first.png'))
    await page.getByLabel('尾帧图片', { exact: true }).setInputFiles(picture('last.png'))
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect.poll(() => fixture.estimates.length).toBe(1)
    expect(fixture.estimates[0]).toMatchObject({ modeId: 'mode_first_last', durationSec: 8, resolution: '1080p', aspectRatio: '9:16' })
    expect(fixture.writes).toEqual([])
  } finally { fixture.release() }
})

for (const width of [768, 1024, 1080, 1100, 1128, 1130, 1134, 1280]) {
  test(`mode toolbar keeps all transition frames stable with the expanded sidebar at ${width}px`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'Expanded desktop sidebar geometry uses explicit desktop viewports')
    await page.setViewportSize({ width, height: 1000 })
    await mockApi(page)
    await page.route('**/api/v1/client/create/options?*', async route => {
      const mode = new URL(route.request().url()).searchParams.get('modeId')
      await frames(page, 4)
      return route.fulfill({ json: { ...textOptions, minImages: mode === 'mode_first_last' ? 2 : mode === 'mode_multi' ? 1 : 0, maxImages: mode === 'mode_first_last' ? 2 : 4 } })
    })
    await page.goto('/app/create')
    await expect.poll(() => page.locator('[data-slot="sidebar"]').evaluate(element => element.getBoundingClientRect().width)).toBe(240)
    await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
    await expect(page.locator('.creation-composer')).toHaveAttribute('aria-busy', 'false')
    await page.evaluate(() => document.fonts.ready)
    for (const mode of ['首尾帧', '多图参考', '文生视频']) {
      const tab = page.getByRole('tab', { name: mode, exact: true })
      await tab.scrollIntoViewIfNeeded()
      await frames(page)
      await startProbe(page)
      try {
        await tab.click()
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        await expect(page.locator('.creation-composer')).toHaveAttribute('aria-busy', 'false')
        await frames(page, 4)
        assertStable(await samples(page))
      } finally { await attachProbe(page, testInfo) }
    }
  })
}

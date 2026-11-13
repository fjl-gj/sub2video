import { expect, test, type Page } from '@playwright/test'
import type { Pending } from '../src/features/create/pending'
import { fillPrompt, mockApi } from './fixtures'

const taskPath = /\/api\/v1\/client\/tasks$/
const priceChangedMessage = '价格已变化，请重新预估费用并确认后再生成。'
type Submission = { payload: Record<string, unknown>; key: string }

function quote(total: number) {
  return {
    available: true,
    selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } },
    billing: { estimatedTotal: total, pricePerSecond: 0.043333333333, currency: 'CNY' },
  }
}

async function openCreation(page: Page) {
  await page.goto('/app/create')
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await fillPrompt(page, '画面描述', '清晨的海岸，镜头缓缓推进。')
}

async function openConfirmation(page: Page, total: string) {
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByText(`¥ ${total}`, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true })
  await expect(dialog).toContainText(`确认金额 ¥ ${total}`)
  await expect(dialog).toContainText('价格变化需重新预估确认')
  return dialog
}

async function reservations(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('sub2video-pending-submissions', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const stored = await new Promise<unknown>((resolve, reject) => {
        const request = database.transaction('requests', 'readonly').objectStore('requests').get('usr_fixture')
        request.onsuccess = () => resolve(request.result ?? null)
        request.onerror = () => reject(request.error)
      })
      return { indexed: stored, local: JSON.parse(localStorage.getItem('sub2video.pending-creation.usr_fixture') || 'null') as unknown }
    } finally { database.close() }
  })
}

async function seedHistoricalPending(page: Page) {
  // A hard reload intentionally does not flush the debounced draft. Wait for
  // this fixture's prompt to be committed before installing the old request.
  const prompt = await page.getByLabel('画面描述', { exact: true }).inputValue()
  await expect.poll(() => page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('sub2video-react-drafts', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise<string>((resolve, reject) => {
        const request = database.transaction('drafts', 'readonly').objectStore('drafts').get('usr_fixture')
        request.onsuccess = () => resolve((request.result as { draft?: { prompt?: string } } | undefined)?.draft?.prompt || '')
        request.onerror = () => reject(request.error)
      })
    } finally { database.close() }
  })).toBe(prompt)
  const pending: Pending = {
    requestId: 'historical-request-without-amount',
    payload: { modeId: 'mode_text', modelId: 'model_h3', durationSec: 10, resolution: '480p', aspectRatio: '9:16', generateAudio: false, prompt: '历史请求不能自动改价', title: '历史请求', sourceMeta: {} },
  }
  await page.evaluate(async value => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('sub2video-pending-submissions', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('requests', 'readwrite')
        transaction.objectStore('requests').put(value, 'usr_fixture')
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
      })
      localStorage.setItem('sub2video.pending-creation.usr_fixture', JSON.stringify(value))
    } finally { database.close() }
  }, pending)
  await page.reload()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(prompt)
  await expect(page.getByRole('button', { name: '核对原请求', exact: true })).toBeEnabled()
  await expect(page.getByText('旧提交缺少确认金额。先核对原请求，未创建时需重新预估确认。', { exact: true })).toBeVisible()
  return pending
}

test('the final video confirmation sends the quoted total without calculating a different price', async ({ page }) => {
  await mockApi(page)
  const submissions: Submission[] = []
  let estimates = 0
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates++
    expect(route.request().postDataJSON()).not.toHaveProperty('expectedTotal')
    return route.fulfill({ json: quote(0.26) })
  })
  await page.route(taskPath, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    submissions.push({ payload: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] })
    return route.fulfill({ status: 201, json: { task: { id: 'tsk_1' } } })
  })
  await openCreation(page)
  const dialog = await openConfirmation(page, '0.26')
  expect(estimates).toBe(1)
  expect(submissions).toHaveLength(0)
  const bounds = await dialog.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  await page.screenshot({ path: test.info().outputPath('video-confirmed-price.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(submissions).toHaveLength(1)
  expect(submissions[0].payload).toMatchObject({ expectedTotal: 0.26, durationSec: 6, prompt: '清晨的海岸，镜头缓缓推进。' })
  expect(submissions[0].key).toBeTruthy()
  expect(await reservations(page)).toEqual({ indexed: null, local: null })
})

test('PRICE_CHANGED releases the rejected request and requires a new estimate and explicit confirmation', async ({ page }) => {
  await mockApi(page)
  const submissions: Submission[] = []
  let estimates = 0
  await page.route('**/api/v1/client/tasks/estimate', route => route.fulfill({ json: quote(++estimates === 1 ? 0.26 : 0.42) }))
  await page.route(taskPath, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    submissions.push({ payload: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] })
    return submissions.length === 1
      ? route.fulfill({ status: 409, json: { code: 'PRICE_CHANGED', message: '价格已更新', expectedTotal: 0.42 } })
      : route.fulfill({ status: 201, json: { task: { id: 'tsk_1' } } })
  })
  await openCreation(page)
  await (await openConfirmation(page, '0.26')).getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true })).not.toBeVisible()
  await expect(page.getByRole('alert')).toContainText(priceChangedMessage)
  await expect(page.getByRole('button', { name: '核对原请求', exact: true })).not.toBeVisible()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  expect(await reservations(page)).toEqual({ indexed: null, local: null })
  expect(submissions).toHaveLength(1)
  expect(estimates).toBe(1)
  await page.reload()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '核对原请求', exact: true })).not.toBeVisible()
  expect(estimates).toBe(1)
  expect(submissions).toHaveLength(1)
  const dialog = await openConfirmation(page, '0.42')
  expect(submissions).toHaveLength(1)
  await dialog.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(submissions).toHaveLength(2)
  expect(submissions[1].payload.expectedTotal).toBe(0.42)
  expect(submissions[1].key).not.toBe(submissions[0].key)
})

for (const receipt of ['lost', 'malformed', 'other-conflict'] as const) {
  test(`a ${receipt} receipt keeps the original amount, payload and key when the draft and current quote change`, async ({ page }) => {
    await mockApi(page)
    const submissions: Submission[] = []
    let estimates = 0
    await page.route('**/api/v1/client/tasks/estimate', route => route.fulfill({ json: quote(++estimates === 1 ? 0.26 : 0.48) }))
    await page.route(taskPath, route => {
      if (route.request().method() !== 'POST') return route.fallback()
      submissions.push({ payload: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] })
      if (submissions.length > 1) return route.fulfill({ json: { task: { id: 'tsk_1' }, idempotentReplay: true } })
      if (receipt === 'lost') return route.abort('failed')
      if (receipt === 'malformed') return route.fulfill({ json: { balance: 255.74 } })
      return route.fulfill({ status: 409, json: { code: 'SUBMIT_UNKNOWN', message: '原请求尚待核对' } })
    })
    await openCreation(page)
    await (await openConfirmation(page, '0.26')).getByRole('button', { name: '确认并生成', exact: true }).click()
    await expect(page.getByRole('button', { name: '核对原请求', exact: true })).toBeEnabled()
    expect(submissions).toHaveLength(1)
    const stored = { requestId: submissions[0].key, payload: submissions[0].payload }
    expect(await reservations(page)).toEqual({ indexed: stored, local: stored })
    await page.reload()
    await expect(page.getByRole('button', { name: '核对原请求', exact: true })).toBeEnabled()
    await fillPrompt(page, '画面描述', '新的草稿不能替换原确认金额或原始参数')
    await page.getByRole('button', { name: '创作偏好', exact: true }).click()
    await page.getByRole('combobox', { name: '时长', exact: true }).click()
    await page.getByRole('option', { name: '10 秒', exact: true }).click()
    await page.getByRole('combobox', { name: '分辨率', exact: true }).click()
    await page.getByRole('option', { name: '480P', exact: true }).click()
    await page.getByRole('button', { name: '收起创作偏好', exact: true }).click()
    await page.getByRole('button', { name: '预估费用', exact: true }).click()
    await expect(page.getByText('¥ 0.48', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
    expect(submissions).toHaveLength(1)
    await page.getByRole('button', { name: '核对原请求', exact: true }).click()
    await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
    expect(submissions).toHaveLength(2)
    expect(submissions[1]).toEqual(submissions[0])
    expect(submissions[1].payload.expectedTotal).toBe(0.26)
    expect(estimates).toBe(2)
    expect(await reservations(page)).toEqual({ indexed: null, local: null })
  })
}

for (const exists of [true, false]) {
  test(`historical pending without an amount ${exists ? 'reconciles the existing task unchanged' : 'requires a fresh price only after an explicit not-created receipt'}`, async ({ page }) => {
    await mockApi(page)
    const submissions: Submission[] = []
    let estimates = 0
    await page.route('**/api/v1/client/tasks/estimate', route => { estimates++; return route.fulfill({ json: quote(0.42) }) })
    await page.route(taskPath, route => {
      if (route.request().method() !== 'POST') return route.fallback()
      submissions.push({ payload: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] })
      if (!exists && submissions.length === 1) return route.fulfill({ status: 409, json: { code: 'PRICE_CHANGED', message: '请重新预估确认金额' } })
      return route.fulfill({ json: { task: { id: 'tsk_1' }, idempotentReplay: exists } })
    })
    await openCreation(page)
    const historical = await seedHistoricalPending(page)
    expect(submissions).toHaveLength(0)
    expect(estimates).toBe(0)
    await page.getByRole('button', { name: '核对原请求', exact: true }).click()
    await expect.poll(() => submissions.length).toBe(1)
    expect(submissions[0]).toEqual({ payload: historical.payload, key: historical.requestId })
    expect(submissions[0].payload).not.toHaveProperty('expectedTotal')
    if (exists) {
      await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
      expect(estimates).toBe(0)
    } else {
      await expect(page.getByRole('alert')).toContainText(priceChangedMessage)
      await expect(page.getByRole('button', { name: '核对原请求', exact: true })).not.toBeVisible()
      await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
      expect(estimates).toBe(0)
      expect(await reservations(page)).toEqual({ indexed: null, local: null })
      const dialog = await openConfirmation(page, '0.42')
      expect(submissions).toHaveLength(1)
      await dialog.getByRole('button', { name: '确认并生成', exact: true }).click()
      await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
      expect(submissions).toHaveLength(2)
      expect(submissions[1].key).not.toBe(historical.requestId)
      expect(submissions[1].payload.expectedTotal).toBe(0.42)
    }
    expect(await reservations(page)).toEqual({ indexed: null, local: null })
  })
}

test('a pending replacement estimate cannot submit the previously displayed price', async ({ page }) => {
  await mockApi(page)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let estimates = 0
  let submissions = 0
  await page.route('**/api/v1/client/tasks/estimate', async route => {
    if (++estimates > 1) await gate
    return route.fulfill({ json: quote(estimates === 1 ? 0.26 : 0.42) })
  })
  await page.route(taskPath, route => { if (route.request().method() === 'POST') submissions++; return route.fallback() })
  await openCreation(page)
  const first = await openConfirmation(page, '0.26')
  await first.getByRole('button', { name: '继续编辑', exact: true }).click()
  const composer = page.getByRole('region', { name: '镜头编辑器', exact: true })
  const before = await composer.boundingBox()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  try {
    await expect.poll(() => estimates).toBe(2)
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
    await expect(page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true })).not.toBeVisible()
    const pending = await composer.boundingBox()
    expect(Math.abs(pending!.height - before!.height)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(pending!.y - before!.y)).toBeLessThanOrEqual(0.5)
    expect(submissions).toBe(0)
  } finally { release() }
  await expect(page.getByText('¥ 0.42', { exact: true })).toBeVisible()
  const updated = await composer.boundingBox()
  expect(Math.abs(updated!.height - before!.height)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(updated!.y - before!.y)).toBeLessThanOrEqual(0.5)
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true })).toContainText('确认金额 ¥ 0.42')
  expect(submissions).toBe(0)
})

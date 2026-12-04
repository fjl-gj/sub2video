import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'
import type { TaskDetail, TaskItem, TaskList } from '../src/features/tasks/types'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const videoPath = fileURLToPath(new URL('../public/brand/auth/creator-studio-loop.mp4', import.meta.url))
const videoBytes = readFileSync(videoPath)

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

function task(patch: Partial<TaskItem> = {}): TaskItem {
  return { ...fixtureTask, kind: 'video', id: 'tsk_refresh', title: '持续更新的镜头', status: '生成中', progress: 25, ...patch }
}

function list(items: TaskItem[]): TaskList {
  return {
    items, total: items.length, page: 1, pageSize: 10,
    counts: { 全部: items.length, 排队中: 0, 生成中: items.filter(item => item.status === '生成中').length, 已完成: items.filter(item => item.status === '已完成').length, 失败: items.filter(item => item.status === '失败').length },
  }
}

function signed(path: string, signature: string) {
  return `https://objects.example.test/sub2video/${path}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=fixture&X-Amz-Date=20990101T000000Z&X-Amz-Expires=600&X-Amz-SignedHeaders=host&X-Amz-Signature=${signature}`
}

function statusButton(page: Page, status: string) {
  return page.getByLabel('按任务状态筛选', { exact: true }).getByRole('button', { name: new RegExp(`^${status}(?:\\s|\\d|$)`) })
}

async function clock(page: Page) {
  await page.clock.install({ time: new Date('2026-11-15T00:00:00+08:00') })
}

test('a five-second task poll changes progress without unmounting cached cards while the response is pending', async ({ page }) => {
  await mockApi(page)
  await clock(page)
  const response = gate()
  let requests = 0
  await page.route(/\/api\/v1\/client\/tasks(?:\?|$)/, async route => {
    requests++
    if (requests > 1) await response.ready
    return route.fulfill({ json: list([task({ progress: requests === 1 ? 25 : 65 })]) })
  })
  try {
    await page.goto('/app/tasks')
    const card = page.locator('.task-tile').filter({ hasText: '持续更新的镜头' })
    await expect(card).toContainText('25%')
    const original = await card.elementHandle()
    if (!original) throw new Error('The initial task card was not mounted')
    await page.clock.fastForward(5100)
    await expect.poll(() => requests).toBe(2)
    const results = page.getByRole('region', { name: '任务列表', exact: true })
    await expect(results).toHaveAttribute('aria-busy', 'true')
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    await expect(card).toContainText('25%')
    await expect(card.locator('[data-slot="skeleton"]')).toHaveCount(0)
    response.release()
    await expect(card).toContainText('65%')
    await expect(results).toHaveAttribute('aria-busy', 'false')
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    expect(requests).toBe(2)
  } finally { response.release() }
})

test('a failed same-selection refresh keeps cached cards and scroll, exposes an inline error, and recovers in place', async ({ page }, info) => {
  await mockApi(page)
  await clock(page)
  const failure = gate()
  let requests = 0
  const items = Array.from({ length: 10 }, (_, index) => task({ id: `tsk_cached_${index}`, title: `缓存镜头 ${index + 1}`, status: '已完成', progress: 100 }))
  await page.route(/\/api\/v1\/client\/tasks(?:\?|$)/, async route => {
    requests++
    if (requests === 2) {
      await failure.ready
      return route.fulfill({ status: 503, json: { message: '任务查询暂时不可用' } })
    }
    return route.fulfill({ json: list(items) })
  })
  try {
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 650 })
    await page.goto('/app/tasks')
    const cards = page.locator('.task-tile')
    await expect(cards).toHaveCount(10)
    const original = await cards.first().elementHandle()
    if (!original) throw new Error('The initial task card was not mounted')
    const results = page.getByRole('region', { name: '任务列表', exact: true })
    await results.evaluate(element => { element.scrollTop = 180 })
    await expect.poll(() => results.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    const scroll = await results.evaluate(element => element.scrollTop)
    await page.getByRole('button', { name: '刷新任务', exact: true }).click()
    await expect.poll(() => requests).toBe(2)
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    failure.release()
    await expect(page.getByRole('alert')).toContainText('任务更新失败')
    await expect(page.getByRole('alert')).toContainText('任务查询暂时不可用')
    const screenshot = info.outputPath('task-refresh-error.png')
    await page.screenshot({ path: screenshot, animations: 'disabled' })
    await info.attach('task-refresh-error', { path: screenshot, contentType: 'image/png' })
    await expect(cards).toHaveCount(10)
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    expect(await results.evaluate(element => element.scrollTop)).toBeCloseTo(scroll, 0)
    await page.getByRole('button', { name: '刷新任务', exact: true }).click()
    await expect.poll(() => requests).toBe(3)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(results).toHaveAttribute('aria-busy', 'false')
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    expect(await results.evaluate(element => element.scrollTop)).toBeCloseTo(scroll, 0)
  } finally { failure.release() }
})

test('rotating only a signed thumbnail signature preserves the loaded image while an actual object change loads the new media', async ({ page }) => {
  await mockApi(page)
  let requests = 0
  const mediaRequests: string[] = []
  await page.route('https://objects.example.test/**', route => {
    mediaRequests.push(route.request().url())
    return route.fulfill({ contentType: 'image/png', body: png })
  })
  await page.route(/\/api\/v1\/client\/tasks(?:\?|$)/, route => {
    requests++
    return route.fulfill({ json: list([task({ kind: 'image', status: '已完成', progress: 100, thumbUrl: signed(requests < 3 ? 'results/first.png' : 'results/second.png', `signature-${requests}`) })]) })
  })
  await page.goto('/app/tasks')
  const image = page.getByRole('img', { name: '持续更新的镜头', exact: true })
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
  const original = await image.elementHandle()
  if (!original) throw new Error('The initial thumbnail was not mounted')
  const source = await image.getAttribute('src')
  expect(mediaRequests).toHaveLength(1)
  await page.getByRole('button', { name: '刷新任务', exact: true }).click()
  await expect.poll(() => requests).toBe(2)
  await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
  await expect(image).toHaveAttribute('src', source!)
  expect(await original.evaluate(element => element.isConnected)).toBe(true)
  expect(mediaRequests).toHaveLength(1)
  await page.getByRole('button', { name: '刷新任务', exact: true }).click()
  await expect.poll(() => requests).toBe(3)
  await expect(image).toHaveAttribute('src', /\/results\/second\.png\?/)
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
  expect(mediaRequests).toHaveLength(2)
})

test('task detail refresh failure and signature renewal preserve the native video element and paused playback position', async ({ page }, info) => {
  await mockApi(page)
  const failure = gate()
  let requests = 0
  const mediaRequests: string[] = []
  await page.route('https://objects.example.test/**', route => {
    mediaRequests.push(route.request().url())
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '')
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Math.min(Number(range[2]), videoBytes.length - 1) : videoBytes.length - 1
      return route.fulfill({ status: 206, contentType: 'video/mp4', headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${videoBytes.length}` }, body: videoBytes.subarray(start, end + 1) })
    }
    return route.fulfill({ contentType: 'video/mp4', headers: { 'Accept-Ranges': 'bytes' }, body: videoBytes })
  })
  await page.route(/\/api\/v1\/client\/tasks\/tsk_refresh(?:\?|$)/, async route => {
    requests++
    if (requests === 2) {
      await failure.ready
      return route.fulfill({ status: 503, json: { message: '状态查询暂时不可用' } })
    }
    const data: TaskDetail = { ...task({ status: '已完成', progress: 100 }), prompt: '清晨的海岸，镜头缓缓向前推进。', aspectRatio: '16:9', generateAudio: false, refundAmount: 0, failureReason: '', executionWaiting: false, deliveryStatus: 'ready', downloadUrl: signed('results/video.mp4', `signature-${requests}`), createdAt: '2026-11-15T00:00:00+08:00', updatedAt: `2026-11-15T00:00:0${requests}+08:00` }
    return route.fulfill({ json: data })
  })
  try {
    await page.goto('/app/tasks/tsk_refresh')
    const video = page.getByRole('region', { name: '生成结果', exact: true }).locator('video')
    await expect(video).toBeVisible()
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2)
    await video.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play() })
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.seekable.length ? element.seekable.end(element.seekable.length - 1) : 0)).toBeGreaterThan(1.25)
    await video.evaluate(async (element: HTMLVideoElement) => {
      element.pause()
      await new Promise<void>(resolve => { element.addEventListener('seeked', () => resolve(), { once: true }); element.currentTime = 1.25 })
    })
    await expect(video).toHaveJSProperty('currentTime', 1.25)
    await expect(video).toHaveJSProperty('paused', true)
    const original = await video.elementHandle()
    if (!original) throw new Error('The native video player was not mounted')
    const source = await video.getAttribute('src')
    const initialMediaRequests = mediaRequests.length
    await page.getByRole('button', { name: '刷新状态', exact: true }).click()
    await expect.poll(() => requests).toBe(2)
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    failure.release()
    await expect(page.getByRole('alert')).toContainText('任务状态更新失败')
    const screenshot = info.outputPath('task-detail-refresh-error.png')
    await page.screenshot({ path: screenshot, animations: 'disabled' })
    await info.attach('task-detail-refresh-error', { path: screenshot, contentType: 'image/png' })
    await expect(video).toHaveCount(1)
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    await expect(video).toHaveJSProperty('currentTime', 1.25)
    await page.getByRole('button', { name: '刷新状态', exact: true }).click()
    await expect.poll(() => requests).toBe(3)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '刷新状态', exact: true })).toBeEnabled()
    expect(await original.evaluate(element => element.isConnected)).toBe(true)
    await expect(video).toHaveAttribute('src', source!)
    await expect(video).toHaveJSProperty('currentTime', 1.25)
    await expect(video).toHaveJSProperty('paused', true)
    expect(mediaRequests).toHaveLength(initialMediaRequests)
  } finally { failure.release() }
})

test('a task poll still pending after multiple five-second intervals never starts overlapping requests', async ({ page }) => {
  await mockApi(page)
  await clock(page)
  const response = gate()
  let requests = 0
  let inFlight = 0
  let maximumInFlight = 0
  await page.route(/\/api\/v1\/client\/tasks(?:\?|$)/, async route => {
    requests++
    inFlight++
    maximumInFlight = Math.max(maximumInFlight, inFlight)
    try {
      if (requests > 1) await response.ready
      return await route.fulfill({ json: list([task()]) })
    } finally { inFlight-- }
  })
  try {
    await page.goto('/app/tasks')
    await expect(page.getByRole('link', { name: '查看 持续更新的镜头', exact: true })).toBeVisible()
    await page.clock.fastForward(5100)
    await expect.poll(() => requests).toBe(2)
    await page.clock.fastForward(10000)
    expect(requests).toBe(2)
    expect(maximumInFlight).toBe(1)
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'true')
    response.release()
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
    await page.clock.fastForward(5100)
    await expect.poll(() => requests).toBe(3)
    expect(maximumInFlight).toBe(1)
  } finally { response.release() }
})

test('rapid task filters abort the obsolete request and retain the latest selected results', async ({ page }) => {
  await mockApi(page)
  const obsolete = gate()
  let oldRequested = false
  let oldAborted = false
  page.on('requestfailed', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/client/tasks' && url.searchParams.get('status') === '已完成' && /ABORTED|abort/i.test(request.failure()?.errorText || '')) oldAborted = true
  })
  await page.route(/\/api\/v1\/client\/tasks(?:\?|$)/, async route => {
    const status = new URL(route.request().url()).searchParams.get('status')
    if (status === '已完成') {
      oldRequested = true
      await obsolete.ready
      if (oldAborted) return
      return route.fulfill({ json: list([task({ title: '过期的已完成结果', status: '已完成', progress: 100 })]) })
    }
    return route.fulfill({ json: list([task({ title: status === '失败' ? '最新的失败结果' : '初始结果', status: status || '已完成', progress: 100 })]) })
  })
  try {
    await page.goto('/app/tasks')
    await expect(page.getByText('初始结果', { exact: true })).toBeVisible()
    await statusButton(page, '已完成').click()
    await expect.poll(() => oldRequested).toBe(true)
    await statusButton(page, '失败').click()
    await expect(page.getByText('最新的失败结果', { exact: true })).toBeVisible()
    await expect(statusButton(page, '失败')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => oldAborted).toBe(true)
    obsolete.release()
    await expect(page.getByText('过期的已完成结果', { exact: true })).toHaveCount(0)
    await expect(page.getByText('最新的失败结果', { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
  } finally { obsolete.release() }
})

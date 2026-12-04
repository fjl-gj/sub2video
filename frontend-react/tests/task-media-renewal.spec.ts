import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const title = '可续期的参考图片'

function signed(signature: string, expires = 3600) {
  return `https://objects.example.test/sub2video/results/renewal.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=fixture&X-Amz-Date=20261115T000000Z&X-Amz-Expires=${expires}&X-Amz-SignedHeaders=host&X-Amz-Signature=${signature}`
}

async function completedImageTask(page: Page, source: (request: number) => string) {
  let reads = 0
  await page.route(/\/api\/v1\/client\/tasks(?:\?|$)/, route => {
    reads += 1
    return route.fulfill({ json: {
      items: [{ ...fixtureTask, id: 'tsk_media_renewal', title, kind: 'image', status: '已完成', progress: 100, thumbUrl: source(reads) }],
      total: 1, page: 1, pageSize: 10,
      counts: { 全部: 1, 排队中: 0, 生成中: 0, 已完成: 1, 失败: 0 },
    } })
  })
  return () => reads
}

async function decoded(image: Locator) {
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
}

test('a still-usable signed thumbnail is retained and renews near expiry without another task request', async ({ page }) => {
  await mockApi(page)
  // Match the signed date explicitly so this regression does not depend on
  // the calendar date or the browser's local time zone.
  await page.clock.install({ time: new Date('2026-11-15T00:00:00Z') })
  const initial = signed('initial', 90)
  const latest = signed('renewed', 3600)
  const mediaSignatures: (string | null)[] = []
  await page.route('https://objects.example.test/**', route => {
    mediaSignatures.push(new URL(route.request().url()).searchParams.get('X-Amz-Signature'))
    return route.fulfill({ contentType: 'image/png', body: png })
  })
  const reads = await completedImageTask(page, request => request === 1 ? initial : latest)
  await page.goto('/app/tasks')
  const image = page.getByRole('img', { name: title, exact: true })
  await decoded(image)
  const originalImage = await image.elementHandle()
  const originalCard = await page.locator('.task-tile').elementHandle()
  if (!originalImage || !originalCard) throw new Error('The initial task media was not mounted')
  await page.getByRole('button', { name: '刷新任务', exact: true }).click()
  await expect.poll(reads).toBe(2)
  await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
  await expect(image).toHaveAttribute('src', initial)
  expect(mediaSignatures).toEqual(['initial'])
  // The chosen URL expires after 90 seconds; renewal should use the already
  // received complete URL before expiry, without fetching task data again.
  await page.clock.fastForward(61000)
  await expect(image).toHaveAttribute('src', latest)
  await decoded(image)
  expect(mediaSignatures).toEqual(['initial', 'renewed'])
  expect(reads()).toBe(2)
  expect(await image.evaluate((element, original) => element === original, originalImage)).toBe(true)
  expect(await originalCard.evaluate(element => element.isConnected)).toBe(true)
})

test('a failed pinned thumbnail retries the newest signed URL and a later renewal recovers after rejection', async ({ page }) => {
  await mockApi(page)
  await page.clock.install({ time: new Date('2026-11-15T00:00:00Z') })
  const mediaSignatures: (string | null)[] = []
  await page.route('https://objects.example.test/**', route => {
    const signature = new URL(route.request().url()).searchParams.get('X-Amz-Signature')
    mediaSignatures.push(signature)
    if (signature === 'signature-2') return route.fulfill({ status: 403, body: '' })
    return route.fulfill({ contentType: 'image/png', body: png })
  })
  const reads = await completedImageTask(page, request => signed(`signature-${request}`))
  await page.goto('/app/tasks')
  const card = page.locator('.task-tile')
  const originalCard = await card.elementHandle()
  const image = page.getByRole('img', { name: title, exact: true })
  await decoded(image)
  if (!originalCard) throw new Error('The initial task card was not mounted')
  await page.getByRole('button', { name: '刷新任务', exact: true }).click()
  await expect.poll(reads).toBe(2)
  await expect(page.getByRole('region', { name: '任务列表', exact: true })).toHaveAttribute('aria-busy', 'false')
  await expect(image).toHaveAttribute('src', signed('signature-1'))
  expect(mediaSignatures).toEqual(['signature-1'])
  // Exercise the real component's browser media-error handler. The candidate
  // URL then receives an actual HTTP rejection from the deterministic fixture.
  await image.dispatchEvent('error')
  await expect.poll(() => mediaSignatures).toEqual(['signature-1', 'signature-2'])
  await expect(image).toHaveCount(0)
  await expect(card.locator('.task-media-empty')).toBeVisible()
  expect(await originalCard.evaluate(element => element.isConnected)).toBe(true)
  await page.getByRole('button', { name: '刷新任务', exact: true }).click()
  await expect.poll(reads).toBe(3)
  await expect(image).toHaveAttribute('src', signed('signature-3'))
  await decoded(image)
  expect(mediaSignatures).toEqual(['signature-1', 'signature-2', 'signature-3'])
  expect(await originalCard.evaluate(element => element.isConnected)).toBe(true)
})

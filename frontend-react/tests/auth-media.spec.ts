import { expect, test, type Page, type Route } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

const filmPattern = '**/brand/auth/creator-studio-loop.mp4'

function trackMediaRequests(page: Page) {
  const requests = { videos: [] as string[], stills: [] as string[] }
  page.on('request', request => {
    if (request.resourceType() === 'media' || /\.(mp4|webm)(?:\?|$)/.test(request.url())) {
      requests.videos.push(request.url())
    }
    if (new URL(request.url()).pathname.startsWith('/brand/auth/showcase/')) requests.stills.push(request.url())
  })
  return requests
}

async function expectArtworkReady(page: Page) {
  const showcase = page.getByRole('complementary', { name: '创作影像展示' })
  await expect(showcase).toBeVisible()
  const artwork = showcase.locator('img')
  await expect(artwork).toHaveCount(1)
  await artwork.evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())))
  await expect(showcase.locator('button, [role="button"], img[src*="/showcase/"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /品牌视频/ })).toHaveCount(0)
}

async function expectActualPlayback(page: Page) {
  const video = page.locator('video')
  await expect(video).toHaveCount(1)
  await expect.poll(() => video.evaluate(element => {
    const media = element as HTMLVideoElement
    return !media.paused && media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
  })).toBe(true)
  const time = await video.evaluate(element => (element as HTMLVideoElement).currentTime)
  await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(time)
  await expect(video).toHaveJSProperty('muted', true)
  await expect(video).toHaveJSProperty('loop', true)
  await expect(video).toHaveJSProperty('controls', false)
  await expect(page.getByRole('button', { name: /品牌视频/ })).toHaveCount(0)
  return video
}

async function setDocumentVisibility(page: Page, hidden: boolean) {
  // Exercise the visibility policy independently of browser-window focus.
  await page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: value ? 'hidden' : 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
}

async function logInToWallet(page: Page) {
  await page.getByLabel('邮箱', { exact: true }).fill(fixtureUser.email)
  await page.getByLabel('密码', { exact: true }).fill('Fixture123!')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/wallet$/)
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
}

test('reduced motion keeps artwork static and mobile never requests the film', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const requests = trackMediaRequests(page)
  await page.goto('/auth/login?redirect=/app/wallet')
  await expect(page.getByRole('heading', { name: '登录', exact: true })).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)

  if ((page.viewportSize()?.width ?? 1440) >= 1024) {
    await expectArtworkReady(page)
  } else {
    for (const width of [390, 320, 1023]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(page.getByRole('complementary', { name: '创作影像展示', includeHidden: true })).toBeHidden()
      await expect(page.getByRole('complementary', { name: '创作影像展示', includeHidden: true }).locator('img')).toHaveCount(0)
      await expect(page.locator('video')).toHaveCount(0)
      await expect(page.getByRole('button', { name: /品牌视频/ })).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      expect(requests.videos).toEqual([])
    }
  }
  expect(requests.videos).toEqual([])
  expect(requests.stills).toEqual([])
  await logInToWallet(page)
})

test('real autoplay has no controls and follows visibility and motion policy', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const requests = trackMediaRequests(page)
  await page.goto('/auth/login')
  if ((page.viewportSize()?.width ?? 1440) < 1024) {
    await expect(page.locator('video')).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 900 })
  }
  await expectArtworkReady(page)
  const video = await expectActualPlayback(page)

  await setDocumentVisibility(page, true)
  await expect(video).toHaveJSProperty('paused', true)
  await expect(video).toHaveCSS('opacity', '0')
  await setDocumentVisibility(page, false)
  await expectActualPlayback(page)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(video).toHaveCount(0)
  await expectArtworkReady(page)
  await setDocumentVisibility(page, true)
  await setDocumentVisibility(page, false)
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(video).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expectActualPlayback(page)
  expect(requests.stills).toEqual([])
})

test('save-data never requests video and leaves the poster and login usable', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
  })
  const requests = trackMediaRequests(page)
  await page.goto('/auth/login?redirect=/app/wallet')
  await expectArtworkReady(page)
  await expect(page.locator('video')).toHaveCount(0)
  await setDocumentVisibility(page, true)
  await setDocumentVisibility(page, false)
  await expect(page.locator('video')).toHaveCount(0)
  await logInToWallet(page)
  expect(requests.videos).toEqual([])
  expect(requests.stills).toEqual([])
})

test('slow, failed and rejected playback retain the poster and leave login usable', async ({ page, browser }) => {
  await mockApi(page, { anonymous: true })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const requests = trackMediaRequests(page)
  let stalled: Route | undefined
  await page.route(filmPattern, route => { stalled = route })
  await page.goto('/auth/login?redirect=/app/wallet', { waitUntil: 'domcontentloaded' })
  await expectArtworkReady(page)
  await expect.poll(() => !!stalled).toBe(true)
  const video = page.locator('video')
  await expect(video).toHaveCount(1)
  expect(await video.evaluate(element => (element as HTMLVideoElement).readyState < HTMLMediaElement.HAVE_CURRENT_DATA)).toBe(true)
  await expect(video).toHaveCSS('opacity', '0')
  await expect(video).toHaveJSProperty('controls', false)
  await expect(page.getByRole('button', { name: /品牌视频/ })).toHaveCount(0)
  await expect(page.getByLabel('邮箱', { exact: true })).toBeEditable()

  if (!stalled) throw new Error('The film request did not reach the controlled failure route')
  await stalled.abort('failed')
  await expect(video).toHaveCount(0)
  await expect(page.getByRole('button', { name: /品牌视频/ })).toHaveCount(0)
  await expectArtworkReady(page)
  const failedRequests = requests.videos.length
  await logInToWallet(page)
  expect(requests.videos).toHaveLength(failedRequests)
  expect(requests.stills).toEqual([])

  const rejection = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference', locale: 'zh-CN' })
  try {
    const rejected = await rejection.newPage()
    await mockApi(rejected, { anonymous: true })
    await rejected.addInitScript(() => {
      HTMLMediaElement.prototype.play = function () {
        Reflect.set(window, 'authMediaPlayRejections', Number(Reflect.get(window, 'authMediaPlayRejections') || 0) + 1)
        return Promise.reject(new DOMException('Playback blocked by browser policy', 'NotAllowedError'))
      }
    })
    const rejectedRequests = trackMediaRequests(rejected)
    await rejected.goto('/auth/login?redirect=/app/wallet')
    await expect.poll(() => rejected.evaluate(() => Number(Reflect.get(window, 'authMediaPlayRejections') || 0))).toBeGreaterThan(0)
    await expectArtworkReady(rejected)
    await expect.poll(() => rejected.locator('video').evaluateAll(media => media.every(element =>
      (element as HTMLVideoElement).paused && getComputedStyle(element).opacity === '0'))).toBe(true)
    await logInToWallet(rejected)
    expect(rejectedRequests.stills).toEqual([])
  } finally {
    await rejection.close()
  }
})

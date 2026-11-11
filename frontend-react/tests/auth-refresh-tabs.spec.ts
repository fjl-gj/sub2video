import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

declare global {
  interface Window {
    authTabsWallet401Settled?: boolean
    authTabsRefreshSettled?: boolean
    authTabsRefreshSent?: number
  }
}

const renewedTokens = {
  accessToken: 'tabs-renewed-access',
  refreshToken: 'tabs-renewed-refresh',
}
type CreationRequest = { body: string | null; key: string; authorization: string }

async function withoutWebLocks(context: BrowserContext) {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
    // Observe actual HTTP dispatch/settling so the contender has processed its
    // 401 before the first refresh is released. No fixed race timing is used.
    const urls = new WeakMap<XMLHttpRequest, string>()
    const open = XMLHttpRequest.prototype.open
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      urls.set(this, String(url))
      return Reflect.apply(open, this, [method, url, ...rest])
    }
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
      const url = urls.get(this) || ''
      if (url.includes('/auth/refresh')) window.authTabsRefreshSent = (window.authTabsRefreshSent || 0) + 1
      this.addEventListener('loadend', () => {
        if (url.includes('/client/wallet') && this.status === 401) {
          setTimeout(() => { window.authTabsWallet401Settled = true }, 0)
        }
        if (url.includes('/auth/refresh')) {
          setTimeout(() => { window.authTabsRefreshSettled = true }, 0)
        }
      }, { once: true })
      return Reflect.apply(send, this, args)
    }
  })
}

async function prepareCreation(page: Page) {
  await page.goto('/app/create')
  await page.getByLabel('画面描述', { exact: true }).fill('跨标签续期保持原始镜头请求')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
}

async function confirmCreation(page: Page) {
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
}

async function expiredCreation(page: Page, requests: CreationRequest[]) {
  await page.route(/\/api\/v1\/client\/tasks$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    const headers = route.request().headers()
    requests.push({ body: route.request().postData(), key: headers['idempotency-key'], authorization: headers.authorization })
    if (headers.authorization === `Bearer ${renewedTokens.accessToken}`) {
      return route.fulfill({ status: 201, json: { task: { id: 'tsk_refresh_tabs' } } })
    }
    return route.fulfill({ status: 401, json: { code: 'TOKEN_EXPIRED' } })
  })
}

async function previousLeaseReleased(page: Page) {
  return page.evaluate(async () => new Promise<boolean>((resolve, reject) => {
    const request = indexedDB.open('s2v-client-auth-refresh-coordination', 1)
    request.onerror = () => reject(new Error('fixture lease could not be read'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('leases', 'readonly').objectStore('leases').get('fixture-session')
      read.onsuccess = () => { db.close(); resolve(read.result === undefined) }
      read.onerror = () => { db.close(); reject(new Error('fixture lease read failed')) }
    }
  }))
}

test('HTTP tabs share one refresh and replay the unchanged creation body and key', async ({ page, context }) => {
  await withoutWebLocks(context)
  await mockApi(page)
  const other = await context.newPage()
  await mockApi(other)
  const creations: CreationRequest[] = []
  await expiredCreation(page, creations)
  let refreshes = 0
  let releaseRefresh: () => void = () => undefined
  const heldRefresh = new Promise<void>(resolve => { releaseRefresh = resolve })
  const refresh = async (route: Route) => {
    refreshes++
    if (refreshes !== 1) return route.fulfill({ status: 401, json: { code: 'INVALID_REFRESH' } })
    await heldRefresh
    return route.fulfill({ json: { token: renewedTokens } })
  }
  for (const target of [page, other]) await target.route('**/api/v1/auth/refresh', refresh)
  let expiredWallet = false
  await other.route('**/api/v1/client/wallet', async route => {
    if (expiredWallet && route.request().headers().authorization !== `Bearer ${renewedTokens.accessToken}`) {
      return route.fulfill({ status: 401, json: { code: 'TOKEN_EXPIRED' } })
    }
    return route.fulfill({ json: { balance: 256, products: [] } })
  })
  try {
  await prepareCreation(page)
  await other.goto('/app/wallet')
  await confirmCreation(page)
  await expect.poll(() => refreshes).toBe(1)
  expiredWallet = true
  const wallet401 = other.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/client/wallet' && response.status() === 401)
  await other.reload()
  await wallet401
  await expect.poll(() => other.evaluate(() => window.authTabsWallet401Settled)).toBe(true)
  expect(await other.evaluate(() => window.authTabsRefreshSent || 0)).toBe(0)
  expect(refreshes).toBe(1)
  releaseRefresh()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_refresh_tabs$/)
  await expect.poll(() => other.evaluate(() => JSON.parse(localStorage.getItem('s2v_client_auth_session') || '{}').accessToken)).toBe(renewedTokens.accessToken)
  expect(other.url()).toContain('/app/wallet')
  expect(refreshes).toBe(1)
  expect(creations).toHaveLength(2)
  expect(creations[1].body).toBe(creations[0].body)
  expect(creations[1].key).toBe(creations[0].key)
  expect(creations[0].key).toBeTruthy()
  expect(creations[1].authorization).toBe(`Bearer ${renewedTokens.accessToken}`)
  } finally { releaseRefresh(); await other.close() }
})

test('an abandoned HTTP refresh lease expires and can be recovered', async ({ page, context }) => {
  await withoutWebLocks(context)
  await mockApi(page)
  const creations: CreationRequest[] = []
  await expiredCreation(page, creations)
  let refreshes = 0
  await page.route('**/api/v1/auth/refresh', route => { refreshes++; return route.fulfill({ json: { token: renewedTokens } }) })
  await prepareCreation(page)
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('s2v-client-auth-refresh-coordination', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('leases')
      request.onerror = () => reject(new Error('fixture lease could not be created'))
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('leases', 'readwrite')
        tx.objectStore('leases').put({ owner: 'closed-test-tab', expiresAt: Date.now() + 250 }, 'fixture-session')
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onabort = () => { db.close(); reject(new Error('fixture lease could not be stored')) }
      }
    })
  })
  await confirmCreation(page)
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_refresh_tabs$/, { timeout: 5000 })
  expect(refreshes).toBe(1)
  expect(creations).toHaveLength(2)
})

test('failed HTTP coordination cannot consume a refresh token or clear the session', async ({ page, context }) => {
  await withoutWebLocks(context)
  await context.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB)
    Object.defineProperty(indexedDB, 'open', { value: (name: string, version?: number) => {
      if (name === 's2v-client-auth-refresh-coordination') throw new DOMException('synthetic coordination denial', 'SecurityError')
      return open(name, version)
    } })
  })
  await mockApi(page)
  const creations: CreationRequest[] = []
  await expiredCreation(page, creations)
  let refreshes = 0
  await page.route('**/api/v1/auth/refresh', route => { refreshes++; return route.fulfill({ json: { token: renewedTokens } }) })
  await prepareCreation(page)
  await confirmCreation(page)
  await expect(page.getByRole('alert').filter({ hasText: '暂时无法协调登录续期' })).toBeVisible()
  expect(refreshes).toBe(0)
  expect(creations).toHaveLength(1)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('s2v_client_auth_session') || '{}').id)).toBe('fixture-session')
})

test('a late HTTP refresh cannot replace a newly authenticated identity', async ({ page, context }) => {
  await withoutWebLocks(context)
  await mockApi(page)
  const other = await context.newPage()
  await mockApi(other)
  const creations: CreationRequest[] = []
  await expiredCreation(page, creations)
  let refreshes = 0
  let releaseRefresh: () => void = () => undefined
  const heldRefresh = new Promise<void>(resolve => { releaseRefresh = resolve })
  await page.route('**/api/v1/auth/refresh', async route => { refreshes++; await heldRefresh; return route.fulfill({ json: { token: renewedTokens } }) })
  for (const target of [page, other]) {
    await target.route('**/api/v1/auth/me', route => route.fulfill({ json: route.request().headers().authorization === 'Bearer other-access' ? { ...fixtureUser, id: 'usr_other', email: 'other@example.test', displayName: '另一个创作者' } : fixtureUser }))
  }
  try {
    await prepareCreation(page)
    await other.goto('/app/wallet')
    await confirmCreation(page)
    await expect.poll(() => refreshes).toBe(1)
    await other.evaluate(() => {
    localStorage.setItem('s2v_client_auth_session', JSON.stringify({ id: 'other-session', accessToken: 'other-access', refreshToken: 'other-refresh', reason: 'authenticated' }))
    localStorage.setItem('s2v_client_access_token', 'other-access')
    localStorage.setItem('s2v_client_refresh_token', 'other-refresh')
  })
    releaseRefresh()
    await expect.poll(() => page.evaluate(() => window.authTabsRefreshSettled)).toBe(true)
    await expect.poll(() => previousLeaseReleased(page)).toBe(true)
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('s2v_client_auth_session') || '{}').id)).toBe('other-session')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('s2v_client_auth_session') || '{}').accessToken)).toBe('other-access')
    expect(creations).toHaveLength(1)
    expect(page.url()).not.toContain('/app/tasks/tsk_refresh_tabs')
  } finally { releaseRefresh(); await other.close() }
})

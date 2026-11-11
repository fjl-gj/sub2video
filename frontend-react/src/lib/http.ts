import axios, { CanceledError, type InternalAxiosRequestConfig } from 'axios'
import { authPortal } from '@/lib/auth-portal'
import {
  getAuthSession,
  invalidateAuthSession,
  sameAuthSession,
  updateAuthTokens,
  type AuthSession,
} from '@/lib/auth-session'

export function getAccessToken() {
  return getAuthSession().accessToken
}
export function getRefreshToken() {
  return getAuthSession().refreshToken
}

const REQUEST_TIMEOUT = 20000
type SessionRequest = InternalAxiosRequestConfig & {
  _authSession?: AuthSession
  _authRetried?: boolean
}

export const http = axios.create({
  baseURL: '/api/v1',
  timeout: REQUEST_TIMEOUT,
})

function usesSession(config: InternalAxiosRequestConfig) {
  const path = (config.url || '').split('?')[0]
  return (
    path !== '/settings/public' &&
    (!path.startsWith('/auth/') || path === '/auth/me')
  )
}

function sessionChanged() {
  return new CanceledError('登录会话已变化，请重试')
}

function refreshCoordinationError() {
  return new Error('暂时无法协调登录续期，请重试或重新登录。')
}

async function performRefresh(
  expected: AuthSession,
  ownsLease?: () => Promise<boolean>,
): Promise<AuthSession> {
  const current = getAuthSession()
  if (current.id !== expected.id) throw sessionChanged()
  if (!sameAuthSession(expected, current)) return current
  try {
    if (ownsLease && !(await ownsLease())) throw refreshCoordinationError()
    const { data } = await axios.post(
      '/api/v1/auth/refresh',
      { refreshToken: expected.refreshToken },
      { timeout: REQUEST_TIMEOUT },
    )
    if (ownsLease && !(await ownsLease())) throw refreshCoordinationError()
    if (!updateAuthTokens(expected, data.token, 'renewed')) {
      const latest = getAuthSession()
      if (latest.id !== expected.id) throw sessionChanged()
      return latest
    }
    return getAuthSession()
  } catch (error) {
    const latest = getAuthSession()
    if (latest.id !== expected.id) throw sessionChanged()
    if (!sameAuthSession(expected, latest)) return latest
    if (
      axios.isAxiosError(error) &&
      (error.response?.status === 401 || error.response?.status === 403)
    ) {
      if (ownsLease && !(await ownsLease())) throw refreshCoordinationError()
      invalidateAuthSession(expected, 'expired')
    }
    // Network failures and 5xx responses do not prove the session is invalid.
    throw error
  }
}

const REFRESH_LEASE_MS = REQUEST_TIMEOUT + 5000
const REFRESH_WAIT_MS = REFRESH_LEASE_MS + 5000
const REFRESH_STORAGE_TIMEOUT = 2000
type RefreshLease = { owner: string; expiresAt: number }

function openRefreshDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest
    try { request = indexedDB.open(`s2v-${authPortal}-auth-refresh-coordination`, 1) }
    catch { reject(refreshCoordinationError()); return }
    let failed = false
    const fail = () => {
      failed = true
      window.clearTimeout(timer)
      reject(refreshCoordinationError())
    }
    const timer = window.setTimeout(fail, REFRESH_STORAGE_TIMEOUT)
    request.onupgradeneeded = () => request.result.createObjectStore('leases')
    request.onerror = fail
    request.onblocked = fail
    request.onsuccess = () => {
      window.clearTimeout(timer)
      if (failed) request.result.close()
      else {
        request.result.onversionchange = () => request.result.close()
        resolve(request.result)
      }
    }
  })
}

// IndexedDB read/write transactions serialize contenders across tabs even on
// HTTP, where Web Locks is unavailable. Records contain no access/refresh token.
function changeRefreshLease(
  db: IDBDatabase,
  sessionId: string,
  owner: string,
  action: 'acquire' | 'renew' | 'release',
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('leases', 'readwrite')
    const store = tx.objectStore('leases')
    let changed = false
    const fail = () => {
      window.clearTimeout(timer)
      reject(refreshCoordinationError())
    }
    const timer = window.setTimeout(() => {
      try { tx.abort() } catch { /* The transaction may already have ended. */ }
      fail()
    }, REFRESH_STORAGE_TIMEOUT)
    tx.onerror = fail
    tx.onabort = fail
    tx.oncomplete = () => {
      window.clearTimeout(timer)
      resolve(changed)
    }
    const request = store.get(sessionId)
    request.onsuccess = () => {
      const value: unknown = request.result
      if (value !== undefined && (typeof value !== 'object' || value === null || !('owner' in value) || typeof value.owner !== 'string' || !('expiresAt' in value) || !Number.isFinite(value.expiresAt))) {
        tx.abort()
        return
      }
      const lease = value as RefreshLease | undefined
      const now = Date.now()
      if (action === 'acquire' && (!lease || lease.expiresAt <= now)) {
        store.put({ owner, expiresAt: now + REFRESH_LEASE_MS } satisfies RefreshLease, sessionId)
        changed = true
      } else if (lease?.owner === owner) {
        if (action === 'release') {
          store.delete(sessionId)
          changed = true
        } else if (action === 'renew' && lease.expiresAt > now) {
          store.put({ owner, expiresAt: now + REFRESH_LEASE_MS } satisfies RefreshLease, sessionId)
          changed = true
        }
      }
    }
  })
}

async function refreshWithIndexedDB(expected: AuthSession): Promise<AuthSession> {
  const db = await openRefreshDatabase()
  const owner = Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16)).join('-')
  const deadline = Date.now() + REFRESH_WAIT_MS
  let acquired = false
  try {
    while (Date.now() < deadline) {
      const current = getAuthSession()
      if (current.id !== expected.id) throw sessionChanged()
      if (!sameAuthSession(expected, current)) return current
      acquired = await changeRefreshLease(db, expected.id, owner, 'acquire')
      if (acquired) break
      await new Promise(resolve => window.setTimeout(resolve, 100))
    }
    if (!acquired) throw refreshCoordinationError()
    let owned = true
    const ownsLease = async () => {
      if (!owned) return false
      const renewed = await changeRefreshLease(db, expected.id, owner, 'renew').catch(() => false)
      owned = owned && renewed
      return owned
    }
    const heartbeat = window.setInterval(() => { void ownsLease() }, 4000)
    try { return await performRefresh(expected, ownsLease) }
    finally { window.clearInterval(heartbeat) }
  } finally {
    if (acquired) await changeRefreshLease(db, expected.id, owner, 'release').catch(() => undefined)
    db.close()
  }
}

async function coordinatedRefresh(expected: AuthSession) {
  // Use native locks on secure origins and an atomic lease on the HTTP UAT
  // origin. A failed coordinator must never consume a token without its lock.
  if (!navigator.locks) return refreshWithIndexedDB(expected)
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    return await navigator.locks.request(
      `s2v-${authPortal}-auth-refresh`,
      { signal: controller.signal },
      async () => {
        window.clearTimeout(timer)
        return performRefresh(expected)
      },
    )
  } finally {
    window.clearTimeout(timer)
  }
}

let refreshing: { session: AuthSession; promise: Promise<AuthSession> } | null =
  null

function refreshSession(session: AuthSession) {
  if (refreshing && sameAuthSession(refreshing.session, session))
    return refreshing.promise
  const pending = { session, promise: coordinatedRefresh(session) }
  refreshing = pending
  const finish = () => {
    if (refreshing === pending) refreshing = null
  }
  void pending.promise.then(finish, finish)
  return pending.promise
}

http.interceptors.request.use((config: SessionRequest) => {
  if (!usesSession(config)) return config
  const session = getAuthSession()
  if (config._authSession && config._authSession.id !== session.id)
    throw sessionChanged()
  config._authSession = session
  if (session.accessToken)
    config.headers.set('Authorization', `Bearer ${session.accessToken}`)
  else config.headers.delete('Authorization')
  return config
})

http.interceptors.response.use(
  (response) => {
    const request = response.config as SessionRequest
    if (request._authSession && request._authSession.id !== getAuthSession().id)
      throw sessionChanged()
    return response
  },
  async (error: unknown) => {
    if (!axios.isAxiosError(error)) return Promise.reject(error)
    const original = error.config as SessionRequest | undefined
    if (
      original?._authSession &&
      original._authSession.id !== getAuthSession().id
    )
      return Promise.reject(sessionChanged())
    if (
      error.response?.status !== 401 ||
      !original?._authSession ||
      !usesSession(original)
    )
      return Promise.reject(error)
    const requested = original._authSession
    const current = getAuthSession()
    if (requested.id !== current.id) return Promise.reject(sessionChanged())
    if (original._authRetried) {
      invalidateAuthSession(requested, 'expired')
      return Promise.reject(error)
    }
    original._authRetried = true
    // A late response may have used the previous access token even though
    // another request (or tab) has already completed renewal.
    if (current.accessToken && current.accessToken !== requested.accessToken)
      return http(original)
    if (!current.refreshToken) {
      invalidateAuthSession(current, 'expired')
      return Promise.reject(error)
    }
    await refreshSession(current)
    if (getAuthSession().id !== requested.id) throw sessionChanged()
    // Replay the original config, preserving data and Idempotency-Key.
    return http(original)
  },
)

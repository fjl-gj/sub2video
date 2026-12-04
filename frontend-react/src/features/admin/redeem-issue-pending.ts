export type IssueTerms = { amount: number; maxUses: number; expiresAt: string; label: string }
export type PendingIssue = { id: string; startedAt: string; terms?: IssueTerms }

const databaseName = 's2v-admin-redeem-issue-guard'
const storeName = 'pending'
const storageTimeout = 3000

function unavailable() { return new Error('无法读取或保存发码核对记录，已暂停后续发放。请恢复浏览器存储后重试。') }

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest
    try { request = indexedDB.open(databaseName, 1) }
    catch { reject(unavailable()); return }
    let failed = false
    const fail = () => { failed = true; window.clearTimeout(timer); reject(unavailable()) }
    const timer = window.setTimeout(fail, storageTimeout)
    request.onupgradeneeded = () => {
      try { request.result.createObjectStore(storeName) }
      catch { try { request.transaction?.abort() } catch { /* Upgrade already ended. */ } fail() }
    }
    request.onerror = fail
    request.onblocked = fail
    request.onsuccess = () => {
      window.clearTimeout(timer)
      if (failed) request.result.close()
      else { request.result.onversionchange = () => request.result.close(); resolve(request.result) }
    }
  })
}

function checked(value: unknown): PendingIssue | null {
  if (value === undefined) return null
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && 'startedAt' in value && typeof value.startedAt === 'string') {
    const result: PendingIssue = { id: value.id, startedAt: value.startedAt }
    const terms = 'terms' in value ? value.terms as Partial<IssueTerms> | undefined : undefined
    if (terms && typeof terms.amount === 'number' && Number.isFinite(terms.amount) && typeof terms.maxUses === 'number' && Number.isInteger(terms.maxUses) && typeof terms.expiresAt === 'string' && typeof terms.label === 'string') {
      result.terms = { amount: terms.amount, maxUses: terms.maxUses, expiresAt: terms.expiresAt, label: terms.label }
    }
    return result
  }
  // An unreadable record still blocks sending until explicitly reconciled.
  return { id: 'unreadable', startedAt: '' }
}

async function pendingRecord(sessionId: string, operation: 'read' | 'reserve' | 'replace' | 'clear', attempt?: PendingIssue, expectedId?: string): Promise<PendingIssue | null> {
  const db = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, operation === 'read' ? 'readonly' : 'readwrite')
      const store = tx.objectStore(storeName)
      let result: PendingIssue | null = null
      let failure: Error | null = null
      const timer = window.setTimeout(() => { try { tx.abort() } catch { /* Already settled. */ } reject(unavailable()) }, storageTimeout)
      tx.onerror = tx.onabort = () => { window.clearTimeout(timer); reject(failure || unavailable()) }
      tx.oncomplete = () => { window.clearTimeout(timer); resolve(result) }
      const request = store.get(sessionId)
      request.onsuccess = () => {
        try {
          result = checked(request.result)
          if (operation === 'reserve' && !result && attempt) { store.put(attempt, sessionId); result = attempt }
          if (operation === 'replace' && attempt) {
            if (result && result.id !== expectedId) { failure = new Error('待核对记录已变化，请重新读取。'); tx.abort(); return }
            store.put(attempt, sessionId); result = attempt
          }
          if (operation === 'clear') {
            if (result && result.id !== expectedId) { failure = new Error('还有另一笔待核对的发码记录，请重新打开核对。'); tx.abort(); return }
            store.delete(sessionId); result = null
          }
        } catch {
          // IndexedDB can throw synchronously (for example quota exhaustion)
          // inside this event handler, outside the Promise executor's catch.
          failure = unavailable()
          try { tx.abort() }
          catch { window.clearTimeout(timer); reject(failure) }
        }
      }
    })
  } finally { db.close() }
}

export const readPendingIssue = (sessionId: string) => pendingRecord(sessionId, 'read')
// Read and reserve share one transaction, so another tab cannot send while a
// request from the same management session has an unresolved receipt.
export const reservePendingIssue = (sessionId: string, attempt: PendingIssue) => pendingRecord(sessionId, 'reserve', attempt)
export const clearPendingIssue = (sessionId: string, id: string) => pendingRecord(sessionId, 'clear', undefined, id)
export const replacePendingIssue = (sessionId: string, id: string, attempt: PendingIssue) => pendingRecord(sessionId, 'replace', attempt, id)

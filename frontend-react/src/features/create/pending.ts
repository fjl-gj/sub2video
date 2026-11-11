import type { TaskPayload } from './types'
export type Pending = { requestId: string; payload: TaskPayload }
const key = (id: string) => `sub2video.pending-creation.${id}`
function legacyPending(id: string): Pending | null {
  const raw = localStorage.getItem(key(id))
  if (!raw) return null
  const parsed = JSON.parse(raw) as Pending
  if (!parsed.requestId || !parsed.payload?.modeId || !parsed.payload?.prompt)
    throw new Error('上次提交记录无法读取，请先在任务列表核对生成结果。')
  return parsed
}
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('sub2video-pending-submissions', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('requests')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(
        new Error('无法保留提交记录，生成请求尚未发送。请检查浏览器存储权限。'),
      )
  })
}
export async function loadPending(id: string): Promise<Pending | null> {
  const db = await database()
  try {
    const stored = await new Promise<Pending | undefined>((resolve, reject) => {
      const request = db
        .transaction('requests', 'readonly')
        .objectStore('requests')
        .get(id)
      request.onsuccess = () => resolve(request.result as Pending | undefined)
      request.onerror = () =>
        reject(new Error('提交记录读取失败，请先核对任务。'))
    })
    return stored || legacyPending(id)
  } finally {
    db.close()
  }
}
export async function savePending(id: string, pending: Pending) {
  if (legacyPending(id))
    throw new Error('已有一笔提交需要核对，请先恢复原请求。')
  const db = await database()
  try {
    // An IndexedDB read/write transaction serializes reservations across tabs,
    // including the HTTP test host where Web Locks is unavailable.
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('requests', 'readwrite')
      tx.objectStore('requests').add(pending, id)
      tx.oncomplete = () => resolve()
      tx.onerror = () =>
        reject(new Error('另一页面已有提交需要核对，请先恢复原请求。'))
      tx.onabort = () => reject(new Error('提交记录未保留，请先核对原请求。'))
    })
    localStorage.setItem(key(id), JSON.stringify(pending))
  } finally {
    db.close()
  }
}
export async function clearPending(id: string, requestId: string) {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('requests', 'readwrite')
      const store = tx.objectStore('requests')
      const request = store.get(id)
      request.onsuccess = () => {
        if ((request.result as Pending | undefined)?.requestId === requestId)
          store.delete(id)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () =>
        reject(
          new Error('任务已返回，但本地提交记录清理失败。请使用原请求核对。'),
        )
    })
    if (legacyPending(id)?.requestId === requestId)
      localStorage.removeItem(key(id))
  } finally {
    db.close()
  }
}
export function requestId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) =>
    value.toString(16),
  ).join('-')
}

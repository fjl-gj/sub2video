import type { ImagePending } from './types'

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('sub2video-image-pending', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('requests')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('无法保留图片提交记录，请检查浏览器存储权限。'))
  })
}
export async function loadImagePending(key: string): Promise<ImagePending | null> {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('requests', 'readonly').objectStore('requests').get(key)
      request.onsuccess = () => resolve((request.result as ImagePending | undefined) || null)
      request.onerror = () => reject(new Error('图片提交记录读取失败，请先核对任务。'))
    })
  } finally { db.close() }
}
export async function reserveImagePending(key: string, value: ImagePending) {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('requests', 'readwrite')
      tx.objectStore('requests').add(value, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(new Error('另一页面已有图片提交需要核对，请先恢复原请求。'))
      tx.onabort = () => reject(new Error('提交记录未保留，生成请求尚未发送。'))
    })
  } finally { db.close() }
}
export async function clearImagePending(key: string, requestId: string) {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('requests', 'readwrite')
      const store = tx.objectStore('requests')
      const request = store.get(key)
      request.onsuccess = () => { if ((request.result as ImagePending | undefined)?.request.clientRequestId === requestId) store.delete(key) }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(new Error('任务已返回，但本地提交记录清理失败，请核对原请求。'))
    })
  } finally { db.close() }
}

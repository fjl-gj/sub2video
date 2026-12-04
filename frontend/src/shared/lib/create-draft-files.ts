import { loadCreateDraft } from './create-draft'

export type CreateDraftFiles = Array<{ id: string; file: File }>

function openDraftFiles(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false
    const request = indexedDB.open('sub2video.create-draft-files', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('materials')
    request.onerror = () => reject(request.error)
    request.onblocked = () => { blocked = true; reject(new Error('草稿素材存储暂时无法打开')) }
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result) }
  })
}

async function accessDraftFiles<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDraftFiles()
  return new Promise((resolve, reject) => {
    try {
      const transaction = database.transaction('materials', mode)
      const request = action(transaction.objectStore('materials'))
      transaction.oncomplete = () => { database.close(); resolve(request.result) }
      transaction.onabort = () => { database.close(); reject(transaction.error || request.error) }
    } catch (error) {
      database.close()
      reject(error)
    }
  })
}

export async function loadCreateDraftFiles(userId: string): Promise<CreateDraftFiles> {
  const stored = await accessDraftFiles<unknown>('readonly', (store) => store.get(userId))
  if (!Array.isArray(stored)) return []
  return stored.filter((entry): entry is CreateDraftFiles[number] =>
    typeof entry?.id === 'string' && entry.file instanceof File,
  )
}

export async function saveCreateDraftFiles(userId: string, files: CreateDraftFiles) {
  const database = await openDraftFiles()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('materials', 'readwrite')
    const store = transaction.objectStore('materials')
    const request = store.get(userId)
    request.onsuccess = () => {
      try {
        const draft = loadCreateDraft(userId)
        const slots = draft ? [draft.firstFrame, draft.lastFrame, ...draft.extraFrames, ...draft.multiFrames] : []
        const retained = new Set([...files.map((entry) => entry.id), ...slots.map((slot) => slot.localFileId), draft?.referenceAudioLocalId])
        const previous = Array.isArray(request.result) ? request.result as CreateDraftFiles : []
        const merged = new Map([...previous, ...files].map((entry) => [entry.id, entry]))
        const current = [...merged.values()].filter((entry) => retained.has(entry.id))
        if (current.length) store.put(current, userId)
        else store.delete(userId)
      } catch { transaction.abort() }
    }
    transaction.oncomplete = () => { database.close(); resolve() }
    transaction.onabort = () => { database.close(); reject(transaction.error || new Error('草稿素材写入失败')) }
  })
}

export async function clearCreateDraftFiles(userId: string) {
  await saveCreateDraftFiles(userId, [])
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { emptyDraft, type Draft, type DraftImage } from './types'
import { removeEmptyPictureTriggers } from '@/lib/prompt-mentions'
import { authPortal, portalForPath } from '@/lib/auth-portal'

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('drafts')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(new Error('浏览器无法保留草稿，请检查存储权限。'))
  })
}
type DraftRow = { draft: Draft; revision: string }
function row(value: DraftRow | Draft | undefined): DraftRow {
  if (!value) return { draft: emptyDraft, revision: '' }
  const restored = 'draft' in value ? value : { draft: value, revision: '' }
  const { audio, ...draft } = restored.draft as Draft & { audio?: DraftImage }
  return { ...restored, draft: { ...draft, audios: draft.audios ?? (audio ? [audio] : []), prompt: removeEmptyPictureTriggers(draft.prompt || '') } }
}
async function readDraft(userId: string): Promise<DraftRow> {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const request = db
        .transaction('drafts', 'readonly')
        .objectStore('drafts')
        .get(userId)
      request.onsuccess = () =>
        resolve(row(request.result as DraftRow | Draft | undefined))
      request.onerror = () => reject(new Error('草稿恢复失败，请重新读取。'))
    })
  } finally {
    db.close()
  }
}
async function writeDraft(
  userId: string,
  draft: Draft,
  expectedRevision: string,
): Promise<string> {
  const db = await database()
  const nextRevision = `${Date.now()}-${Math.random()}`
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite')
      const store = tx.objectStore('drafts')
      const request = store.get(userId)
      let conflict = false
      request.onsuccess = () => {
        if (
          row(request.result as DraftRow | Draft | undefined).revision !==
          expectedRevision
        ) {
          conflict = true
          tx.abort()
          return
        }
        store.put({ draft, revision: nextRevision } satisfies DraftRow, userId)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () =>
        reject(new Error('草稿未能保留，浏览器存储空间可能不足。'))
      tx.onabort = () =>
        reject(
          new Error(
            conflict ? 'DRAFT_CONFLICT' : '草稿保存已中断，请勿关闭页面。',
          ),
        )
    })
    return nextRevision
  } finally {
    db.close()
  }
}

export function useDraft(userId: string | undefined, beforeNavigate?: () => void) {
  const router = useRouter()
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const dirty = useRef(false)
  const revision = useRef('')
  const latest = useRef<Draft>(emptyDraft)
  const conflicted = useRef(false)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const navigationCallback = useRef(beforeNavigate)
  const key = `s2v.react-draft-revision.${userId}`
  useEffect(() => {
    navigationCallback.current = beforeNavigate
  }, [beforeNavigate])
  const reload = useCallback(async () => {
    if (!userId) return
    if (
      dirty.current &&
      !window.confirm(
        '当前页面有尚未保留的修改。读取最新草稿会替换这些修改，是否继续？',
      )
    )
      return
    setReady(false)
    try {
      const restored = await readDraft(userId)
      dirty.current = false
      revision.current = restored.revision
      latest.current = { ...emptyDraft, ...restored.draft }
      setDraft(latest.current)
      conflicted.current = false
      setConflict(false)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '草稿恢复失败。')
    } finally {
      setReady(true)
    }
  }, [userId])
  useEffect(() => {
    void reload()
  }, [reload])
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === key && event.newValue !== revision.current) {
        conflicted.current = true
        setConflict(true)
      }
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [key])
  const flush = useCallback(async () => {
    if (!userId) return
    const persist = async () => {
      if (!dirty.current) return
      if (conflicted.current)
        throw new Error('草稿已在其他页面更新，请先读取最新草稿。')
      const snapshot = latest.current
      try {
        const next = await writeDraft(userId, snapshot, revision.current)
        revision.current = next
        localStorage.setItem(key, next)
        dirty.current = snapshot !== latest.current
        setError('')
      } catch (e) {
        const message = e instanceof Error ? e.message : '草稿保留失败。'
        if (message === 'DRAFT_CONFLICT') {
          conflicted.current = true
          setConflict(true)
          throw new Error('草稿已在其他页面更新，请先读取最新草稿。', {
            cause: e,
          })
        }
        setError(message)
        throw e
      }
    }
    queue.current = queue.current.catch(() => undefined).then(persist)
    return queue.current
  }, [userId, key])
  useEffect(() => {
    if (!ready || !dirty.current || !userId || conflict) return
    const timer = window.setTimeout(() => {
      void flush().catch(() => undefined)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [draft, ready, userId, conflict, flush])
  useEffect(() => {
    let destination: string | null = null
    let saving = false
    let disposed = false
    const saveAndNavigate = async () => {
      saving = true
      try {
        do { await flush() } while (dirty.current && !disposed)
        if (disposed || !destination) return
        const target = new URL(destination)
        destination = null
        saving = false
        if (portalForPath(target.pathname) === authPortal && (target.pathname === '/' || /^\/(app|auth|admin)(\/|$)/.test(target.pathname))) {
          navigationCallback.current?.()
          // A fully qualified href requests document navigation in TanStack Router.
          void router.navigate({ href: target.pathname + target.search + target.hash }).catch(() => undefined)
        } else window.location.assign(target.href)
      } catch {
        // flush keeps the draft/error visible; a failed save must not leave it.
      } finally {
        destination = null
        saving = false
      }
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    const navigate = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
      if (
        (!dirty.current && !saving) ||
        event.defaultPrevented ||
        !link ||
        link.origin !== window.location.origin ||
        (link.target && link.target.toLowerCase() !== '_self') ||
        link.hasAttribute('download') ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      if (link.getAttribute('href')?.trim().startsWith('#') || (link.hash && link.pathname === window.location.pathname && link.search === window.location.search)) {
        destination = null
        return
      }
      event.preventDefault()
      // Keep the event visible to other listeners; the router must wait for the save.
      destination = link.href
      if (!saving) void saveAndNavigate()
    }
    window.addEventListener('beforeunload', beforeUnload)
    document.addEventListener('click', navigate, true)
    return () => {
      disposed = true
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('click', navigate, true)
    }
  }, [flush, router])
  const update = (patch: Partial<Draft>) => {
    if (conflicted.current) return
    dirty.current = true
    latest.current = { ...latest.current, ...patch }
    setDraft(latest.current)
  }
  return { draft, update, ready, error, conflict, reload, flush }
}

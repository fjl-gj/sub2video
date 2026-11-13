import { useCallback, useEffect, useRef, useState } from 'react'
import axios from 'axios'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { getAuthSession } from '@/lib/auth-session'
import type { CanvasDocument, CanvasItem, ImageDraft } from './types'

type Content = Pick<CanvasDocument, 'nodes' | 'viewport' | 'draft'>
const content = (document: CanvasDocument): Content => ({ nodes: document.nodes, viewport: document.viewport, draft: document.draft })

export function useCanvasDocument(projectId: string, initial: CanvasDocument) {
  const client = useQueryClient()
  const [value, setValue] = useState<Content>(() => content(initial))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const latest = useRef(value)
  const revision = useRef(initial.revision)
  const saved = useRef(JSON.stringify(value))
  const busy = useRef(false)
  const conflicted = useRef(false)
  const history = useRef<CanvasItem[][]>([])
  const future = useRef<CanvasItem[][]>([])
  const session = useRef(getAuthSession().id)
  const mounted = useRef(true)
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const persist = useCallback(async (): Promise<boolean> => {
    if (busy.current || conflicted.current || getAuthSession().id !== session.current) return false
    const snapshot = latest.current
    const fingerprint = JSON.stringify(snapshot)
    if (fingerprint === saved.current) return true
    busy.current = true
    if (mounted.current) setSaving(true)
    try {
      const result = await api.put<CanvasDocument>(`/client/projects/${encodeURIComponent(projectId)}/canvas`, { ...snapshot, expectedRevision: revision.current })
      revision.current = result.revision
      client.setQueriesData<CanvasDocument>({ queryKey: ['image-canvas', projectId] }, previous => previous && previous.revision <= result.revision ? result : previous)
      const persisted = new Map(result.nodes.map(node => [node.id, node]))
      const mergeSources = (candidate: Content): Content => {
        let changed = false
        const nodes = candidate.nodes.map(node => {
          const confirmed = persisted.get(node.id)
          if (!node.assetId || confirmed?.assetId !== node.assetId || !confirmed.assetProjectId || node.assetProjectId === confirmed.assetProjectId) return node
          changed = true
          return { ...node, assetProjectId: confirmed.assetProjectId }
        })
        return changed ? { ...candidate, nodes } : candidate
      }
      const acknowledged = JSON.stringify(mergeSources(snapshot))
      saved.current = acknowledged
      const merged = mergeSources(latest.current)
      if (merged !== latest.current) {
        latest.current = merged
        if (mounted.current) setValue(merged)
      }
      if (mounted.current) setError('')
      return true
    } catch (cause) {
      if (axios.isAxiosError(cause) && cause.response?.status === 409) {
        conflicted.current = true
        if (mounted.current) setConflict(true)
      }
      if (mounted.current) setError(errorMessage(cause, '画布暂未保存，请重试。'))
      return false
    } finally {
      busy.current = false
      if (mounted.current) setSaving(false)
    }
  }, [projectId, client])
  const save = useCallback((): Promise<boolean> => {
    // A caller leaving for video creation waits for the complete revision chain,
    // including edits made during an earlier request. A failed write never leaves.
    queue.current = queue.current.catch(() => false).then(async () => {
      do { if (!await persist()) return false } while (JSON.stringify(latest.current) !== saved.current)
      return true
    })
    return queue.current
  }, [persist])
  const replace = useCallback((next: Content) => {
    if (conflicted.current) return
    latest.current = next
    setValue(next)
  }, [])
  const remember = useCallback(() => {
    history.current = [...history.current.slice(-39), structuredClone(latest.current.nodes)]
    future.current = []
    setUndoCount(history.current.length)
    setRedoCount(0)
  }, [])
  const setNodes = useCallback((updater: (items: CanvasItem[]) => CanvasItem[], historical = true) => {
    if (conflicted.current) return
    if (historical) remember()
    replace({ ...latest.current, nodes: updater(latest.current.nodes) })
  }, [remember, replace])
  const setDraft = useCallback((patch: Partial<ImageDraft>) => {
    replace({ ...latest.current, draft: { ...latest.current.draft!, ...patch } })
  }, [replace])
  const setViewport = useCallback((viewport: CanvasDocument['viewport']) => replace({ ...latest.current, viewport }), [replace])
  const undo = useCallback(() => {
    const previous = history.current.pop()
    if (!previous || conflicted.current) return
    future.current.push(structuredClone(latest.current.nodes))
    replace({ ...latest.current, nodes: previous })
    setUndoCount(history.current.length); setRedoCount(future.current.length)
  }, [replace])
  const redo = useCallback(() => {
    const next = future.current.pop()
    if (!next || conflicted.current) return
    history.current.push(structuredClone(latest.current.nodes))
    replace({ ...latest.current, nodes: next })
    setUndoCount(history.current.length); setRedoCount(future.current.length)
  }, [replace])
  const fingerprint = JSON.stringify(value)
  useEffect(() => {
    const timer = window.setTimeout(() => { void save() }, 700)
    return () => window.clearTimeout(timer)
  }, [fingerprint, save])
  useEffect(() => {
    mounted.current = true
    const beforeUnload = (event: BeforeUnloadEvent) => { if (JSON.stringify(latest.current) !== saved.current) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', beforeUnload)
    return () => { mounted.current = false; window.removeEventListener('beforeunload', beforeUnload); void save() }
  }, [save])
  return { value, latest, saving, error, conflict, dirty: fingerprint !== saved.current, setNodes, setDraft, setViewport, remember, undo, redo, undoCount, redoCount, save }
}

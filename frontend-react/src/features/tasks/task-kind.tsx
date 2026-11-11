import { useCallback, useEffect, useState, type SetStateAction } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ImageIcon, Video } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

export type TaskKindFilter = 'all' | 'image' | 'video'

export function taskKindName(kind?: string) {
  return kind === 'image' ? 'AI-Image' : 'AI-Video'
}

export function useTaskKindFilter() {
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const navigate = useNavigate()
  const sourceKind: TaskKindFilter = search.kind === 'image' || search.kind === 'video' ? search.kind : 'all'
  const [selection, setSelection] = useState({ sourceKind, kind: sourceKind, page: 1 })
  const current = selection.sourceKind === sourceKind ? selection : { sourceKind, kind: sourceKind, page: 1 }
  useEffect(() => {
    setSelection(previous => previous.sourceKind === sourceKind ? previous : { sourceKind, kind: sourceKind, page: 1 })
  }, [sourceKind])
  function setKind(value: TaskKindFilter) {
    // Change the query's type and page together before the URL transition commits.
    setSelection({ sourceKind, kind: value, page: 1 })
    void navigate({
      to: window.location.pathname,
      search: { ...search, kind: value === 'all' ? undefined : value },
      replace: true,
      resetScroll: false,
    })
  }
  const setPage = useCallback((value: SetStateAction<number>) => {
    setSelection(previous => {
      const active = previous.sourceKind === sourceKind ? previous : { sourceKind, kind: sourceKind, page: 1 }
      return { ...active, page: typeof value === 'function' ? value(active.page) : value }
    })
  }, [sourceKind])
  return { kind: current.kind, page: current.page, setKind, setPage }
}

export function TaskKindFilters({ value, onChange }: { value: TaskKindFilter; onChange: (value: TaskKindFilter) => void }) {
  return <div role="group" aria-label="按任务类型筛选" className="flex flex-wrap items-center gap-1">
    <Button variant="filter" aria-pressed={value === 'all'} onClick={() => onChange('all')}>全部</Button>
    <Button variant="filter" aria-pressed={value === 'image'} onClick={() => onChange('image')}><ImageIcon />AI-Image</Button>
    <Button variant="filter" aria-pressed={value === 'video'} onClick={() => onChange('video')}><Video />AI-Video</Button>
  </div>
}

export function TaskKindBadge({ kind }: { kind?: string }) {
  const Icon = kind === 'image' ? ImageIcon : Video
  return <Badge variant="secondary"><Icon aria-hidden="true" />{taskKindName(kind)}</Badge>
}

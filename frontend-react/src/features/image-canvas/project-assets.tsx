import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Copy, FolderOpen, ImagePlus, Loader2, LocateFixed, Plus, X } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { PageError } from '@/components/page-shell'
import { AssetImage } from '@/features/library/asset-media'
import { TaskMedia } from '@/features/tasks/task-media'
import type { AssetFile } from '@/features/library/types'
import type { TaskItem, TaskList } from '@/features/tasks/types'
import { CanvasVideo } from './media-node'

export function ProjectAssets({ projectId, projectName, historyProjectId, historyProjectName, open, disabled, referenceDisabled, highlightedId, canvasAssetIds, canvasTaskIds, onClose, onAdd, onDuplicate, onReference, onAddTask, onBrowse, onManage, onTasks }: {
  projectId: string
  projectName: string
  historyProjectId: string
  historyProjectName: string
  open: boolean
  disabled: boolean
  referenceDisabled: boolean
  highlightedId?: string
  canvasAssetIds: string[]
  canvasTaskIds: string[]
  onClose: () => void
  onAdd: (file: AssetFile) => void
  onDuplicate: (file: AssetFile) => void
  onReference: (file: AssetFile) => void
  onAddTask: (task: TaskItem) => void
  onBrowse: () => void
  onManage: () => void
  onTasks: () => void
}) {
  const [tab, setTab] = useState<'assets' | 'history'>('assets')
  const [page, setPage] = useState(1)
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = panel.current
    const canvas = element?.closest('.image-canvas')
    const stage = element?.parentElement
    if (!element || !canvas || !stage || !open) return
    const measure = () => element.style.setProperty('--canvas-assets-height', `${Math.max(0, canvas.getBoundingClientRect().bottom - stage.getBoundingClientRect().top - 16)}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [open])
  const assets = useQuery({ queryKey: ['canvas-project-assets', projectId], queryFn: () => api.get<{ items: AssetFile[] }>(`/client/projects/${encodeURIComponent(projectId)}/assets`), enabled: open && !!projectId && tab === 'assets' })
  const tasks = useQuery({ queryKey: ['canvas-project-tasks', historyProjectId, page], queryFn: () => api.get<TaskList>('/client/tasks', { projectId: historyProjectId, page, pageSize: 12 }), enabled: open && !!historyProjectId && tab === 'history', refetchInterval: query => query.state.data?.items.some(item => ['排队中', '生成中'].includes(item.status)) ? 3000 : false })
  if (!open) return null
  const files = assets.data?.items.filter(file => file.type === 'image' || file.type === 'video') || []
  const query = tab === 'assets' ? assets : tasks
  const name = tab === 'assets' ? projectName : historyProjectName
  return <aside ref={panel} className="image-canvas-assets" aria-label="项目资产展示">
    <header><div><h2>项目资产</h2><p className="image-canvas-assets-project" title={name}>{name}</p></div><Button variant="ghost" size="icon-sm" aria-label="收起项目资产" onClick={onClose}><X /></Button></header>
    <div className="image-canvas-assets-tabs" role="group" aria-label="项目素材范围"><Button variant="filter" size="sm" aria-pressed={tab === 'assets'} onClick={() => setTab('assets')}>已存资产</Button><Button variant="filter" size="sm" aria-pressed={tab === 'history'} onClick={() => setTab('history')}>生成记录</Button></div>
    {query.error ? <PageError error={query.error} retry={() => { void query.refetch() }} /> : query.isPending ? <div className="image-canvas-assets-empty" role="status"><Loader2 className="size-5 animate-spin" />正在读取{tab === 'assets' ? '资产' : '生成记录'}</div> : tab === 'assets' ? !files.length ? <p className="image-canvas-assets-empty">暂无图片或视频资产</p> : <div className="image-canvas-assets-grid scroll-surface">
      {files.map(file => {
        const placed = canvasAssetIds.includes(file.id)
        return <article key={file.id} data-highlighted={file.id === highlightedId || undefined}>
          <button className="image-canvas-asset-thumb" type="button" aria-label={`${placed ? '定位画布图片' : '将图片添加到画布'} ${file.name}`} disabled={disabled} onClick={() => onAdd(file)}>{file.type === 'video' ? <CanvasVideo path={file.url || `/client/assets/${encodeURIComponent(file.id)}`} name={file.name} /> : <AssetImage path={file.url || `/client/assets/${encodeURIComponent(file.id)}`} name={file.name} />}</button>
          <div className="image-canvas-asset-info"><span title={file.name}>{file.name}</span>{placed && <Badge variant="secondary">已在画布</Badge>}<div><Button variant="ghost" size="icon-sm" aria-label={`${placed ? '定位画布' : '添加到画布'} ${file.name}`} disabled={disabled} onClick={() => onAdd(file)}>{placed ? <LocateFixed /> : <Plus />}</Button><Button variant="ghost" size="icon-sm" aria-label={`再放一份 ${file.name}`} title="再放一份" disabled={disabled} onClick={() => onDuplicate(file)}><Copy /></Button>{file.type === 'image' && <Button variant="ghost" size="icon-sm" aria-label={`用作参考 ${file.name}`} disabled={referenceDisabled || /\.(gif|svg|avif)$/i.test(file.name)} onClick={() => onReference(file)}><ImagePlus /></Button>}</div></div>
        </article>
      })}
    </div> : !tasks.data?.items.length ? <p className="image-canvas-assets-empty">暂无项目生成记录</p> : <div className="image-canvas-assets-history scroll-surface">
      {tasks.data.items.map(task => <article key={task.id}><div className="image-canvas-history-thumb"><TaskMedia url={task.thumbUrl} title={task.title} kind={task.kind} active={['排队中', '生成中'].includes(task.status)} /></div><div className="image-canvas-history-info"><p title={task.title}>{task.title || task.id}</p><div><Badge variant="secondary">{task.kind === 'image' ? 'AI-Image' : 'AI-Video'}</Badge><span>{task.status}</span></div><span>{task.savedToProject ? '已存资产' : '未存资产'}</span><Button variant="outline" size="sm" disabled={disabled} onClick={() => onAddTask(task)}>{canvasTaskIds.includes(task.id) ? <LocateFixed /> : <Plus />}{canvasTaskIds.includes(task.id) ? '定位画布' : '放到画布'}</Button></div></article>)}
      {(tasks.data.total > 12 || page > 1) && <div className="image-canvas-history-pages"><Button variant="ghost" size="sm" disabled={page === 1 || tasks.isFetching} onClick={() => setPage(value => value - 1)}>上一页</Button><span>{page} / {Math.max(1, Math.ceil(tasks.data.total / 12))}</span><Button variant="ghost" size="sm" disabled={page * 12 >= tasks.data.total || tasks.isFetching} onClick={() => setPage(value => value + 1)}>下一页</Button></div>}
    </div>}
    <footer>{tab === 'assets' ? <><Button variant="ghost" size="sm" onClick={onBrowse}>其他项目</Button><Button variant="outline" size="sm" onClick={onManage}><FolderOpen />管理资产</Button></> : <Button variant="outline" size="sm" onClick={onTasks}>全部项目任务</Button>}</footer>
  </aside>
}

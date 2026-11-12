import { useQuery } from '@tanstack/react-query'
import { FolderOpen, ImagePlus, Loader2, Plus, X } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { PageError } from '@/components/page-shell'
import { AssetImage } from '@/features/library/asset-media'
import type { AssetFile } from '@/features/library/types'

export function ProjectAssets({ projectId, open, disabled, referenceDisabled, highlightedId, onClose, onAdd, onReference, onBrowse, onManage }: {
  projectId: string
  open: boolean
  disabled: boolean
  referenceDisabled: boolean
  highlightedId?: string
  onClose: () => void
  onAdd: (file: AssetFile) => void
  onReference: (file: AssetFile) => void
  onBrowse: () => void
  onManage: () => void
}) {
  const query = useQuery({ queryKey: ['canvas-project-assets', projectId], queryFn: () => api.get<{ items: AssetFile[] }>(`/client/projects/${encodeURIComponent(projectId)}/assets`, { type: 'image' }), enabled: open && !!projectId })
  if (!open) return null
  const files = query.data?.items.filter(file => file.type === 'image') || []
  return <aside className="image-canvas-assets" aria-label="项目资产展示">
    <header><h2>项目资产</h2><Button variant="ghost" size="icon-sm" aria-label="收起项目资产" onClick={onClose}><X /></Button></header>
    {query.error ? <PageError error={query.error} retry={() => { void query.refetch() }} /> : query.isPending ? <div className="image-canvas-assets-empty" role="status"><Loader2 className="size-5 animate-spin" />正在读取资产</div> : !files.length ? <p className="image-canvas-assets-empty">暂无图片资产</p> : <div className="image-canvas-assets-grid scroll-surface">
      {files.map(file => <article key={file.id} data-highlighted={file.id === highlightedId || undefined}>
        <button className="image-canvas-asset-thumb" type="button" aria-label={`将 ${file.name} 添加到画布`} disabled={disabled} onClick={() => onAdd(file)}><AssetImage path={file.url || `/client/assets/${encodeURIComponent(file.id)}`} name={file.name} /></button>
        <div className="image-canvas-asset-info"><span title={file.name}>{file.name}</span><div><Button variant="ghost" size="icon-sm" aria-label={`添加到画布 ${file.name}`} disabled={disabled} onClick={() => onAdd(file)}><Plus /></Button><Button variant="ghost" size="icon-sm" aria-label={`用作参考 ${file.name}`} disabled={referenceDisabled || /\.(gif|svg|avif)$/i.test(file.name)} onClick={() => onReference(file)}><ImagePlus /></Button></div></div>
      </article>)}
    </div>}
    <footer><Button variant="ghost" size="sm" onClick={onBrowse}>其他项目</Button><Button variant="outline" size="sm" onClick={onManage}><FolderOpen />管理资产</Button></footer>
  </aside>
}

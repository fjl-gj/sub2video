import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight, Folder, Image, Loader2, Search } from 'lucide-react'
import { api } from '@/lib/api'
import { AssetImage } from '@/features/library/asset-media'
import { EmptyState, PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { commonFolder, folderContents, imageAssets, type PickerAsset } from './asset-picker-model'
import type { AssetSource } from './types'

type PickerProps = { open: boolean; onOpenChange: (open: boolean) => void; onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus']; onSelect: (source: AssetSource) => void; initialProjectId?: string; title?: string; allowAllImages?: boolean }
type ProjectList = { items: { id: string; name: string }[]; currentProjectId: string }

export function AssetPicker({ open, onOpenChange, onCloseAutoFocus, onSelect, initialProjectId = '', title = '从资产中选择', allowAllImages = false }: PickerProps) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="creation-asset-picker" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{allowAllImages ? '图片素材' : 'JPG、PNG 或 WebP 图片'}</DialogDescription></DialogHeader>
      {open && <ProjectPicker key={initialProjectId} initialProjectId={initialProjectId} allowAllImages={allowAllImages} onSelect={source => { onSelect(source); onOpenChange(false) }} />}
    </DialogContent>
  </Dialog>
}

function ProjectPicker({ initialProjectId, allowAllImages, onSelect }: { initialProjectId: string; allowAllImages: boolean; onSelect: (source: AssetSource) => void }) {
  const [selectedProject, setSelectedProject] = useState('')
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectList>('/client/projects', { trashed: false }) })
  const preferred = selectedProject || initialProjectId || projects.data?.currentProjectId
  const projectId = (projects.data?.items.find(item => item.id === preferred) || projects.data?.items.find(item => item.id === projects.data?.currentProjectId) || projects.data?.items[0])?.id || ''
  const projectField = <div className="creation-asset-field"><Label htmlFor="picker-project">项目</Label><Select value={projectId} onValueChange={setSelectedProject} disabled={projects.isPending}><SelectTrigger id="picker-project" className="w-full"><SelectValue placeholder="选择项目" /></SelectTrigger><SelectContent>{projects.data?.items.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent></Select></div>
  return <AssetBrowser projectId={projectId} projectField={projectField} projectPending={projects.isPending} projectError={projects.error} retryProjects={() => { void projects.refetch() }} allowAllImages={allowAllImages} onSelect={onSelect} />
}

function AssetBrowser({ projectId, projectField, projectPending, projectError, retryProjects, allowAllImages, onSelect }: { projectId: string; projectField: ReactNode; projectPending: boolean; projectError: Error | null; retryProjects: () => void; allowAllImages: boolean; onSelect: (source: AssetSource) => void }) {
  const [view, setView] = useState<{ projectId: string; directory: string[] | null; search: string }>({ projectId, directory: null, search: '' })
  if (view.projectId !== projectId) setView({ projectId, directory: null, search: '' })
  const search = view.projectId === projectId ? view.search : ''
  const directory = view.projectId === projectId ? view.directory : null
  const viewport = useRef<HTMLDivElement>(null)
  const breadcrumbs = useRef<HTMLElement>(null)
  const assets = useQuery({ queryKey: ['creation-asset-picker', projectId], queryFn: async () => {
    const result = await api.get<{ items: PickerAsset[] }>(`/client/projects/${encodeURIComponent(projectId)}/assets`, { type: 'image' })
    if (!Array.isArray(result.items)) throw new Error('图片列表读取失败，请重试')
    return result
  }, enabled: !!projectId, staleTime: 0, refetchOnWindowFocus: false, retry: false })
  const eligible = useMemo(() => imageAssets(assets.data?.items || [], allowAllImages), [assets.data, allowAllImages])
  const path = directory ?? commonFolder(eligible)
  const pathKey = JSON.stringify(path)
  useEffect(() => {
    const navigation = breadcrumbs.current
    if (navigation) navigation.scrollLeft = navigation.scrollWidth - navigation.clientWidth
  }, [pathKey])
  const contents = folderContents(eligible, path, search)
  const busy = projectPending || !!projectId && assets.isFetching
  const error = projectError || assets.error
  const disabled = busy || !!error || !projectId
  function browse(next: string[]) {
    setView({ projectId, directory: next, search: '' })
    if (viewport.current) { viewport.current.scrollTop = 0; viewport.current.focus({ preventScroll: true }) }
  }
  function find(value: string) {
    setView({ projectId, directory: path, search: value })
    if (viewport.current) viewport.current.scrollTop = 0
  }
  function choose(item: PickerAsset) {
    if (disabled) return
    onSelect({ type: 'asset', id: item.id, name: item.name, url: item.url || `/api/v1/client/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(item.id)}`, projectId, sourceTask: item.sourceTask })
  }
  return <>
    <div className="creation-asset-fields">{projectField}<div className="creation-asset-field"><Label htmlFor="picker-search">搜索图片</Label><div className="creation-asset-search"><Search aria-hidden="true" /><Input id="picker-search" value={search} onChange={event => find(event.target.value)} placeholder="图片名称" disabled={disabled} /></div></div></div>
    <div className="creation-asset-location"><nav ref={breadcrumbs} className="creation-asset-breadcrumbs scroll-surface" aria-label="资产目录路径"><Button variant="ghost" size="sm" disabled={disabled} aria-current={!path.length ? 'page' : undefined} onClick={() => browse([])}>项目根目录</Button>{path.map((name, index) => <span key={JSON.stringify(path.slice(0, index + 1))}><ChevronRight aria-hidden="true" /><Button variant="ghost" size="sm" title={path.slice(0, index + 1).join('/')} aria-label={name} aria-current={index === path.length - 1 ? 'page' : undefined} disabled={disabled} onClick={() => browse(path.slice(0, index + 1))}>{name}</Button></span>)}</nav><span className="creation-asset-count">{contents.count} 张图片</span></div>
    <div ref={viewport} className="creation-asset-body scroll-surface" role="region" aria-label="资产浏览内容" aria-busy={busy} tabIndex={0}>
      {error ? <PageError error={error} retry={() => { retryProjects(); void assets.refetch() }} /> : busy && !assets.data ? <div className="creation-asset-loading" role="status"><Loader2 className="size-5 animate-spin" /><span className="sr-only">正在读取图片</span></div> : !contents.folders.length && !contents.files.length ? <EmptyState variant="plain" icon={Image} title={search.trim() ? '没有找到匹配的图片' : '没有可用的图片'} /> : <fieldset disabled={disabled} className="creation-asset-grid">
        {contents.folders.map(folder => <button type="button" key={JSON.stringify(folder.path)} className="creation-asset-folder" aria-label={`进入文件夹 ${folder.name}`} title={folder.path.join('/')} onClick={() => browse(folder.path)}><Folder aria-hidden="true" /><span className="creation-asset-name">{folder.name}</span><span className="creation-asset-folder-count">{folder.count} 张</span></button>)}
        {contents.files.map(item => <button type="button" key={item.id} aria-label={item.name} className="creation-asset-option" onClick={() => choose(item)}><span className="creation-asset-thumb"><AssetImage path={item.url || `/api/v1/client/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(item.id)}`} name={item.name} /></span><span className="creation-asset-name" title={item.name}>{item.name}</span><span className="creation-asset-path" title={(item.folderPath || []).join('/') || '项目根目录'}>{(item.folderPath || []).join(' / ') || '项目根目录'}</span></button>)}
      </fieldset>}
    </div>
    <DialogFooter className="shrink-0"><Button variant="ghost" asChild><Link to="/app/assets" search={projectId ? { project: projectId } : undefined}>管理资产</Link></Button></DialogFooter>
  </>
}

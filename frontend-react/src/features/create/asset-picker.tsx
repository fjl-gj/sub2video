import { useState, type ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Search, Image, Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { AssetImage } from '@/features/library/asset-media'
import { EmptyState, PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { AssetSource } from './types'

type Asset = { id: string; name: string; type: string; url?: string; folderPath?: string[]; sourceTask?: string }
export function AssetPicker({ open, onOpenChange, onCloseAutoFocus, onSelect, initialProjectId = '', title = '从资产中选择', allowAllImages = false }: { open: boolean; onOpenChange: (open: boolean) => void; onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus']; onSelect: (source: AssetSource) => void; initialProjectId?: string; title?: string; allowAllImages?: boolean }) {
  const [selectedProject, setSelectedProject] = useState('')
  const [search, setSearch] = useState('')
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<{ items: { id: string; name: string }[]; currentProjectId: string }>('/client/projects', { trashed: false }), enabled: open })
  const preferredProject = selectedProject || initialProjectId
  const projectId = projects.data?.items.some(item => item.id === preferredProject) ? preferredProject : projects.data?.currentProjectId || projects.data?.items[0]?.id || ''
  const assets = useQuery({ queryKey: ['creation-asset-picker', projectId, search], queryFn: () => api.get<{ items: Asset[] }>(`/client/projects/${encodeURIComponent(projectId)}/assets`, { type: 'image', keyword: search }), enabled: open && !!projectId })
  const eligibleAssets = assets.data?.items.filter(item => item.type === 'image' && (allowAllImages || /\.(jpe?g|png|webp)$/i.test(item.name.trim()) || !/\.[a-z0-9]{1,8}$/i.test(item.name.trim()))) || []
  function changeOpen(value: boolean) {
    if (!value) { setSelectedProject(''); setSearch('') }
    onOpenChange(value)
  }
  return <Dialog open={open} onOpenChange={changeOpen}><DialogContent className="creation-asset-picker" onCloseAutoFocus={onCloseAutoFocus}><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{allowAllImages ? '图片素材' : 'JPG、PNG 或 WebP 图片'}</DialogDescription></DialogHeader><div className="creation-asset-fields flex flex-wrap gap-3"><div className="min-w-0 flex-1 space-y-2"><Label htmlFor="picker-project">项目</Label><Select value={projectId} onValueChange={setSelectedProject}><SelectTrigger id="picker-project" className="w-full"><SelectValue placeholder="选择项目" /></SelectTrigger><SelectContent>{projects.data?.items.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent></Select></div><div className="min-w-0 flex-1 space-y-2"><Label htmlFor="picker-search">搜索图片</Label><div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input id="picker-search" className="pl-9" value={search} onChange={e => setSearch(e.target.value)} placeholder="图片名称" /></div></div></div>{projects.error || assets.error ? <PageError error={projects.error || assets.error} retry={() => { void projects.refetch(); void assets.refetch() }} /> : projects.isPending || assets.isPending && projectId ? <div className="creation-asset-loading"><Loader2 className="size-5 animate-spin" /></div> : !eligibleAssets.length ? <EmptyState variant="plain" icon={Image} title="没有可用的图片" /> : <div className="creation-asset-grid scroll-surface">{eligibleAssets.map(item => <button type="button" key={item.id} aria-label={item.name} className="creation-asset-option" onClick={() => { onSelect({ type: 'asset', id: item.id, name: item.name, url: item.url || `/api/v1/client/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(item.id)}`, projectId, sourceTask: item.sourceTask }); changeOpen(false) }}><span className="creation-asset-thumb"><AssetImage path={item.url || `/api/v1/client/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(item.id)}`} name={item.name} /></span><span className="truncate text-left text-sm">{item.name}</span></button>)}</div>}<DialogFooter className="shrink-0"><Button variant="ghost" asChild><Link to="/app/assets" search={projectId ? { project: projectId } : undefined}>管理资产</Link></Button></DialogFooter></DialogContent></Dialog>
}

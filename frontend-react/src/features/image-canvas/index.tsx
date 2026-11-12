import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import axios from 'axios'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Background, BackgroundVariant, ReactFlow, ReactFlowProvider, useReactFlow, type NodeChange } from '@xyflow/react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, AtSign, Check, ChevronDown, Copy, Download, Expand, FileImage, FolderOpen, FolderPlus, Hand, ImagePlus, Loader2, Maximize2, MousePointer2, Plus, Redo2, RefreshCw, Save, SlidersHorizontal, Trash2, Type, Undo2, Upload, Video, X, ZoomIn, ZoomOut } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { getAuthSession } from '@/lib/auth-session'
import { useAuth } from '@/lib/auth'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PromptEditor, type PromptEditorHandle } from '@/components/ui/prompt-editor'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AssetPicker } from '@/features/create/asset-picker'
import { CreationModeNavigation } from '@/features/create/mode-navigation'
import { requestId } from '@/features/create/pending'
import type { AssetSource } from '@/features/create/types'
import { AssetImage, downloadAsset } from '@/features/library/asset-media'
import type { AssetFile, ProjectList } from '@/features/library/types'
import { MediaNode, useImageTask, type CanvasMediaNode } from './media-node'
import { clearImagePending, loadImagePending, reserveImagePending } from './pending'
import { useCanvasDocument } from './use-canvas-document'
import { ProjectAssets } from './project-assets'
import { invalidatePictureMentions, pictureMentionError, removePictureMention } from '@/lib/prompt-mentions'
import { emptyImageDraft, resultPath, type CanvasDocument, type CanvasItem, type ImageCatalog, type ImageEstimate, type ImageModel, type ImagePending, type ImageTask } from './types'
import '@xyflow/react/dist/style.css'
import '@/features/create/create.css'
import './image-canvas.css'

const nodeTypes = { media: MediaNode }
const imageSourcePath = (id: string) => `/client/assets/${encodeURIComponent(id)}`
const qualityName: Record<string, string> = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' }
const safeId = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : ''
const modelPrice = (item: ImageModel) => {
  const prices = item.prices.map(price => price.pricePerImage).filter(price => Number.isFinite(price) && price > 0)
  return prices.length ? `¥${Math.min(...prices).toFixed(2)}／张${Math.max(...prices) > Math.min(...prices) ? '起' : ''}` : '未定价'
}

export default function ImageCanvasPage() {
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const [selectedProject, setSelectedProject] = useState(() => safeId(search.project))
  const [newProject, setNewProject] = useState(false)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [projectError, setProjectError] = useState('')
  const [reload, setReload] = useState(0)
  const client = useQueryClient()
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectList>('/client/projects', { trashed: false }) })
  const projectId = projects.data?.items.some(project => project.id === selectedProject) ? selectedProject : projects.data?.currentProjectId || projects.data?.items[0]?.id || ''
  const canvas = useQuery({ queryKey: ['image-canvas', projectId, reload], queryFn: () => api.get<CanvasDocument>(`/client/projects/${encodeURIComponent(projectId)}/canvas`), enabled: !!projectId, staleTime: Infinity, gcTime: 0 })
  function selectProject(id: string) {
    setSelectedProject(id)
    const url = new URL(window.location.href)
    url.searchParams.set('project', id)
    url.searchParams.delete('fromTask')
    url.searchParams.delete('fromAsset')
    url.searchParams.delete('assetAction')
    window.history.replaceState(null, '', url.pathname + url.search)
  }
  async function createProject(event: FormEvent) {
    event.preventDefault()
    if (!name.trim() || creating) return
    setCreating(true); setProjectError('')
    try {
      const result = await api.post<{ project: { id: string } }>('/client/projects', { name: name.trim(), desc: '' })
      await client.invalidateQueries({ queryKey: ['projects'] })
      selectProject(result.project.id); setNewProject(false); setName('')
    } catch (cause) { setProjectError(errorMessage(cause)) }
    finally { setCreating(false) }
  }
  const projectControls = <div className="image-canvas-project-controls"><Label htmlFor="canvas-project" className="sr-only">画布项目</Label><Select value={projectId} onValueChange={selectProject}><SelectTrigger id="canvas-project"><SelectValue placeholder="选择项目" /></SelectTrigger><SelectContent>{projects.data?.items.map(project => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}</SelectContent></Select><Button variant="ghost" size="icon" aria-label="新建画布项目" title="新建项目" onClick={() => setNewProject(true)}><FolderPlus /></Button></div>
  return <>
    {projects.error ? <PageError error={projects.error} retry={() => { void projects.refetch() }} /> : !projectId ? <section className="image-canvas-setup"><FileImage /><h1>图片画布</h1>{projects.isPending ? <p role="status">正在读取项目…</p> : <Button onClick={() => setNewProject(true)}><Plus />新建项目</Button>}</section> : canvas.error ? <div className="image-canvas-setup">{projectControls}<PageError error={canvas.error} retry={() => { void canvas.refetch() }} /></div> : !canvas.data ? <section className="image-canvas-setup" role="status"><Loader2 className="animate-spin" />正在打开画布…</section> : <ReactFlowProvider key={`${projectId}:${reload}`}><CanvasEditor projectId={projectId} initial={{ ...canvas.data, draft: { ...emptyImageDraft, ...canvas.data.draft } }} projectControls={projectControls} fromTask={safeId(search.fromTask)} fromAsset={safeId(search.fromAsset)} assetAction={search.assetAction === 'reference' ? 'reference' : 'canvas'} onReload={() => setReload(value => value + 1)} /></ReactFlowProvider>}
    <Dialog open={newProject} onOpenChange={value => { if (!creating) setNewProject(value) }}><DialogContent><DialogHeader><DialogTitle>新建项目</DialogTitle><DialogDescription>图片画布与视频资产保存在同一项目中。</DialogDescription></DialogHeader><form onSubmit={event => { void createProject(event) }} className="space-y-4"><div className="space-y-2"><Label htmlFor="image-project-name">项目名称</Label><Input id="image-project-name" maxLength={80} value={name} onChange={event => setName(event.target.value)} required disabled={creating} /></div>{projectError && <p role="alert" className="image-canvas-error">{projectError}</p>}<DialogFooter><Button type="button" variant="outline" disabled={creating} onClick={() => setNewProject(false)}>取消</Button><Button type="submit" disabled={creating || !name.trim()}>{creating && <Loader2 className="animate-spin" />}创建项目</Button></DialogFooter></form></DialogContent></Dialog>
  </>
}

function CanvasEditor({ projectId, initial, projectControls, fromTask, fromAsset, assetAction, onReload }: { projectId: string; initial: CanvasDocument; projectControls: React.ReactNode; fromTask: string; fromAsset: string; assetAction: 'canvas' | 'reference'; onReload: () => void }) {
  const auth = useAuth()
  const client = useQueryClient()
  const navigate = useNavigate()
  const flow = useReactFlow<CanvasMediaNode>()
  const document = useCanvasDocument(projectId, initial)
  const draft = document.value.draft || emptyImageDraft
  const catalog = useQuery({ queryKey: ['image-catalog'], queryFn: () => api.get<ImageCatalog>('/client/images/catalog') })
  const model = draft.modelId ? catalog.data?.models.find(item => item.id === draft.modelId) : catalog.data?.models[0]
  const size = draft.size ? model?.sizes.includes(draft.size) ? draft.size : '' : model?.sizes[0] || ''
  const quality = draft.quality ? model?.qualities.includes(draft.quality) ? draft.quality : '' : model?.qualities[0] || ''
  const pricedSizes = model?.sizes.filter(value => model.prices.some(price => price.size === value && price.pricePerImage > 0)) || []
  const pricedQualities = model?.qualities.filter(value => model.prices.some(price => price.size === size && price.quality === value && price.pricePerImage > 0)) || []
  const pricedSelection = !!model?.prices.some(price => price.size === size && price.quality === quality && price.pricePerImage > 0)
  const references = draft.sourceMeta?.refs || []
  const mentionError = pictureMentionError(draft.prompt, references.map((_reference, index) => index + 1))
  const [selection, setSelection] = useState<string[]>([])
  const [hand, setHand] = useState(false)
  const [assetPicker, setAssetPicker] = useState(false)
  const [assetPurpose, setAssetPurpose] = useState<'canvas' | 'reference'>('canvas')
  const [assetsOpen, setAssetsOpen] = useState(false)
  const [assetsProject, setAssetsProject] = useState(projectId)
  const [highlightedAsset, setHighlightedAsset] = useState('')
  const [parameters, setParameters] = useState(false)
  const [composerExpanded, setComposerExpanded] = useState(() => window.matchMedia('(min-width: 768px)').matches)
  const [preview, setPreview] = useState<CanvasItem | null>(null)
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState('')
  const [editingNote, setEditingNote] = useState('')
  const [estimate, setEstimate] = useState<ImageEstimate | null>(null)
  const [estimating, setEstimating] = useState(false)
  const [estimateError, setEstimateError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [pending, setPending] = useState<ImagePending | null>(null)
  const [pendingReady, setPendingReady] = useState(false)
  const [pendingError, setPendingError] = useState('')
  const [saveAction, setSaveAction] = useState<{ item: CanvasItem; action: 'save' | 'reference' | 'video' } | null>(null)
  const [savingAsset, setSavingAsset] = useState(false)
  const [assetError, setAssetError] = useState('')
  const [localFile, setLocalFile] = useState<File | null>(null)
  const [uploadPurpose, setUploadPurpose] = useState<'canvas' | 'reference'>('canvas')
  const [localPreview, setLocalPreview] = useState('')
  const [uploading, setUploading] = useState(false)
  const [restoreDismissed, setRestoreDismissed] = useState('')
  const [importDismissed, setImportDismissed] = useState('')
  const promptRef = useRef<PromptEditorHandle>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const quoteSequence = useRef(0)
  const pendingKey = `${auth.user?.id || ''}:${projectId}`
  const selected = document.value.nodes.find(item => selection.includes(item.id))
  const selectedTask = useImageTask(selected?.taskId)
  const previewTask = useImageTask(preview?.taskId)
  const original = useImageTask(fromTask && restoreDismissed !== fromTask ? fromTask : undefined)
  const incomingAssets = useQuery({ queryKey: ['canvas-import-asset', projectId, fromAsset], queryFn: () => api.get<{ items: AssetFile[] }>(`/client/projects/${encodeURIComponent(projectId)}/assets`, { type: 'image' }), enabled: !!fromAsset && importDismissed !== fromAsset })
  const incomingAsset = incomingAssets.data?.items.find(item => item.id === fromAsset && item.type === 'image')
  const locked = document.conflict || submitting || !pendingReady || !!pending
  const fingerprint = JSON.stringify([projectId, model?.id, size, quality, references])
  const quoteKey = useRef('')
  const hasQuote = !!estimate && quoteKey.current === fingerprint
  const canGenerate = !locked && !!catalog.data?.available && !!model && !!size && !!quality && pricedSelection && !!draft.prompt.trim() && !mentionError && (!references.length || !!model.supportsReference)
  const composerLayout = useRef({ expanded: composerExpanded, references: references.length })
  const fitCanvas = useCallback(() => flow.fitView({ padding: { top: '64px', right: '16px', bottom: '64px', left: '64px' }, maxZoom: 1 }), [flow])

  useEffect(() => {
    const changed = composerLayout.current.expanded !== composerExpanded || composerLayout.current.references !== references.length
    composerLayout.current = { expanded: composerExpanded, references: references.length }
    if (!changed || !window.matchMedia('(max-width: 767px)').matches) return
    // Reframe after an explicit composer/reference change so its resized stage
    // does not leave the selected card underneath the fixed view controls.
    let second = 0
    const first = window.requestAnimationFrame(() => { second = window.requestAnimationFrame(() => { void fitCanvas() }) })
    return () => { window.cancelAnimationFrame(first); window.cancelAnimationFrame(second) }
  }, [composerExpanded, references.length, fitCanvas])

  useEffect(() => {
    let active = true
    setPendingReady(false)
    void loadImagePending(pendingKey).then(value => { if (active) { setPending(value); setPendingReady(true) } }).catch(cause => { if (active) { setPendingError(errorMessage(cause)); setPendingReady(false) } })
    return () => { active = false }
  }, [pendingKey])

  useEffect(() => {
    if (!localFile) { setLocalPreview(''); return }
    const path = URL.createObjectURL(localFile)
    setLocalPreview(path)
    return () => URL.revokeObjectURL(path)
  }, [localFile])

  const onPreview = useCallback((item: CanvasItem) => setPreview(item), [])
  const nodeActions = useRef({ download, asset: revealAsset })
  nodeActions.current = { download, asset: revealAsset }
  const onNodeDownload = useCallback((item: CanvasItem) => { void nodeActions.current.download(item) }, [])
  const onNodeAsset = useCallback((item: CanvasItem) => nodeActions.current.asset(item), [])
  const nodes = useMemo<CanvasMediaNode[]>(() => document.value.nodes.map(item => ({ id: item.id, type: 'media', position: { x: item.x, y: item.y }, style: { width: item.width }, selected: selection.includes(item.id), data: { item, onPreview, onDownload: onNodeDownload, onAsset: onNodeAsset, assetDisabled: document.conflict }, ariaLabel: item.text || '图片', draggable: !document.conflict })), [document.value.nodes, document.conflict, onPreview, onNodeDownload, onNodeAsset, selection])

  function centerPosition() {
    const bounds = flow.getViewport()
    const stage = window.document.querySelector('.image-canvas-stage')?.getBoundingClientRect()
    return stage ? flow.screenToFlowPosition({ x: stage.left + stage.width / 2 - 128, y: stage.top + Math.max(16, stage.height / 2 - 156) }) : { x: -bounds.x + 48, y: -bounds.y + 48 }
  }
  function addItem(patch: Partial<CanvasItem>) {
    const point = selected ? { x: selected.x + selected.width + 32, y: selected.y } : centerPosition()
    const item: CanvasItem = { id: `node_${requestId()}`, type: 'image', x: point.x, y: point.y, width: 256, height: 312, ...patch }
    document.setNodes(items => [...items, item])
    setSelection([item.id])
    return item
  }
  function changeNodes(changes: NodeChange<CanvasMediaNode>[]) {
    const positions = changes.filter(change => change.type === 'position')
    const removed = changes.filter(change => change.type === 'remove').map(change => change.id)
    const selections = changes.filter(change => change.type === 'select')
    if (selections.length) setSelection(previous => { const next = new Set(previous); for (const change of selections) { if (change.selected) next.add(change.id); else next.delete(change.id) } return [...next] })
    if (document.conflict) return
    if (removed.length) document.setNodes(items => items.filter(item => !removed.includes(item.id)))
    if (positions.length) document.setNodes(items => items.map(item => { const change = positions.find(position => position.id === item.id); return change?.position ? { ...item, x: change.position.x, y: change.position.y } : item }), false)
  }
  function removeSelected() {
    if (document.conflict) return
    document.setNodes(items => items.filter(item => !selection.includes(item.id)))
    setSelection([])
  }
  function moveSelected(x: number, y: number) {
    document.setNodes(items => items.map(item => selection.includes(item.id) ? { ...item, x: item.x + x, y: item.y + y } : item))
  }
  function addReference(id: string, type: 'asset' | 'upload' = 'asset') {
    if (locked) return
    if (references.length >= (catalog.data?.maxReferences || 4)) { toast.error('参考图片已达到当前上限'); return }
    if (references.some(item => item.id === id && item.type === type)) return
    document.setDraft({ sourceMeta: { refs: [...references, { type, id }] } })
    setComposerExpanded(true)
  }
  function selectAsset(source: AssetSource) {
    if (assetPurpose === 'reference') addReference(source.id)
    else addItem({ assetId: source.id, assetProjectId: source.projectId, text: source.name })
  }
  function viewAsset(item: CanvasItem) {
    void navigate({ to: '/app/assets', search: { project: item.assetProjectId || projectId, keyword: item.text || '' } })
  }
  function revealAsset(item: CanvasItem) {
    if (!item.assetId) { actionFor(item, 'save'); return }
    setAssetsProject(item.assetProjectId || projectId)
    setHighlightedAsset(item.assetId)
    setAssetsOpen(true)
    setSelection([])
  }
  function chooseUpload(purpose: 'canvas' | 'reference') {
    if (document.conflict || purpose === 'reference' && (locked || references.length >= (catalog.data?.maxReferences || 4))) return
    setUploadPurpose(purpose)
    fileInput.current?.click()
  }
  function dismissAssetImport() {
    setImportDismissed(fromAsset)
    const url = new URL(window.location.href)
    url.searchParams.delete('fromAsset'); url.searchParams.delete('assetAction')
    window.history.replaceState(window.history.state, '', url.pathname + url.search)
  }
  function importAsset() {
    if (!incomingAsset || document.conflict || assetAction === 'reference' && locked) return
    if (assetAction === 'reference') addReference(incomingAsset.id)
    else {
      const existing = document.value.nodes.find(item => item.assetId === incomingAsset.id)
      if (existing) setSelection([existing.id])
      else addItem({ assetId: incomingAsset.id, assetProjectId: projectId, text: incomingAsset.name })
    }
    dismissAssetImport()
  }
  async function estimatePrice() {
    if (!canGenerate || estimating) return
    const sequence = ++quoteSequence.current
    const key = fingerprint
    setEstimating(true); setEstimateError('')
    try {
      const quote = await api.post<ImageEstimate>('/client/images/estimate', { modelId: model!.id, size, quality, count: 1, ...(references.length ? { sourceMeta: { refs: references } } : {}) })
      if (sequence !== quoteSequence.current) return
      quoteKey.current = key; setEstimate(quote); setPendingError('')
    } catch (cause) { if (sequence === quoteSequence.current) { setEstimate(null); setEstimateError(errorMessage(cause)) } }
    finally { if (sequence === quoteSequence.current) setEstimating(false) }
  }
  async function acceptTask(value: ImagePending, task: ImageTask) {
    client.setQueryData(['image-task', task.id], task)
    document.setNodes(items => {
      const existing = items.find(item => item.id === value.nodeId)
      return existing ? items.map(item => item.id === value.nodeId ? { ...item, taskId: task.id, clientRequestId: undefined, text: task.title || value.request.title } : item) : [...items, { id: value.nodeId, type: 'image', ...centerPosition(), width: 256, height: 312, taskId: task.id, text: task.title || value.request.title }]
    }, false)
    await clearImagePending(pendingKey, value.request.clientRequestId)
    setPending(null); setPendingError('')
    await Promise.all([client.invalidateQueries({ queryKey: ['wallet'] }), client.invalidateQueries({ queryKey: ['tasks'] })])
    void document.save()
  }
  async function postPending(value: ImagePending) {
    const sessionId = getAuthSession().id
    setSubmitting(true); setPendingError('')
    try {
      const result = await api.post<{ task: ImageTask }>('/client/images/tasks', value.request)
      if (getAuthSession().id !== sessionId) return
      await acceptTask(value, result.task)
      setConfirm(false); setEstimate(null)
      toast.success('图片任务已创建')
    } catch (cause) {
      if (getAuthSession().id !== sessionId) return
      const code = axios.isAxiosError(cause) ? (cause.response?.data as { code?: string })?.code : ''
      // These receipts are returned before task creation. An unknown response or
      // an idempotency conflict must retain its original request for recovery.
      const definite = !!code && ['BAD_REQUEST', 'INSUFFICIENT_BALANCE', 'PROMPT_REQUIRED', 'UNAVAILABLE_COMBINATION', 'PRICING_CHANGED', 'IMAGE_UNAVAILABLE', 'NOT_FOUND'].includes(code)
      if (definite) {
        await clearImagePending(pendingKey, value.request.clientRequestId)
        setPending(null); setConfirm(false); setEstimate(null)
        document.setNodes(items => items.filter(item => item.id !== value.nodeId), false)
        await client.invalidateQueries({ queryKey: ['image-catalog'] })
      }
      setPendingError(errorMessage(cause, '提交结果尚未确认，请核对原请求。'))
    } finally { setSubmitting(false) }
  }
  async function submit() {
    if (!canGenerate || !hasQuote || !estimate || submitting) return
    setSubmitting(true)
    const nodeId = `node_${requestId()}`
    const value: ImagePending = { nodeId, request: { projectId, modelId: model!.id, prompt: draft.prompt.trim(), title: draft.prompt.trim().slice(0, 60), size, quality, count: 1, ...(references.length ? { sourceMeta: { refs: references } } : {}), clientRequestId: requestId(), pricingRevision: estimate.pricingRevision } }
    try {
      await reserveImagePending(pendingKey, value)
      setPending(value)
      addItem({ id: nodeId, clientRequestId: value.request.clientRequestId, text: value.request.title })
      await postPending(value)
    } catch (cause) { setPendingError(errorMessage(cause)); setSubmitting(false) }
  }
  async function recoverPending() {
    if (!pending || submitting) return
    setSubmitting(true); setPendingError('')
    try {
      const found = await api.get<{ items: ImageTask[] }>('/client/images/tasks', { clientRequestId: pending.request.clientRequestId })
      if (found.items[0]) { await acceptTask(pending, found.items[0]); setSubmitting(false) }
      else await postPending(pending)
    } catch (cause) { setPendingError(errorMessage(cause)); setSubmitting(false) }
  }
  function afterAsset(item: CanvasItem, assetId: string, action: 'save' | 'reference' | 'video') {
    document.setNodes(items => items.map(node => node.id === item.id ? { ...node, assetId, ...(!item.assetId ? { assetProjectId: projectId } : {}) } : node), false)
    if (action === 'reference') addReference(assetId)
    if (action === 'video') void navigate({ to: '/app/create', search: { fromImage: assetId } })
  }
  function actionFor(item: CanvasItem, action: 'save' | 'reference' | 'video') {
    if (item.assetId) { afterAsset(item, item.assetId, action); if (action === 'save') toast.success('图片已在资产中'); return }
    if (!item.taskId) return
    setAssetError(''); setSaveAction({ item, action })
  }
  async function saveAsset() {
    if (!saveAction?.item.taskId || savingAsset) return
    setSavingAsset(true); setAssetError('')
    try {
      const result = await api.post<{ asset: { id: string }; path: string[] }>(`/client/tasks/${encodeURIComponent(saveAction.item.taskId)}/save-to-project`, { projectId })
      if (!result.asset?.id) throw new Error('资产保存未返回有效编号，请重试。')
      afterAsset(saveAction.item, result.asset.id, saveAction.action)
      if (saveAction.action === 'save') {
        setAssetsProject(projectId)
        setHighlightedAsset(result.asset.id)
        setAssetsOpen(true)
        setSelection([])
      }
      setSaveAction(null)
      await Promise.all([client.invalidateQueries({ queryKey: ['projects'] }), client.invalidateQueries({ queryKey: ['project-nodes'] }), client.invalidateQueries({ queryKey: ['project-search'] }), client.invalidateQueries({ queryKey: ['creation-asset-picker'] }), client.invalidateQueries({ queryKey: ['canvas-project-assets'] }), client.invalidateQueries({ queryKey: ['storage'] })])
      toast.success('图片已保存到项目资产')
    } catch (cause) { setAssetError(errorMessage(cause)) }
    finally { setSavingAsset(false) }
  }
  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024 || !file.size) { toast.error('请选择12MB以内的JPG、PNG或WebP图片'); return }
    setAssetError(''); setLocalFile(file)
  }
  async function uploadFile() {
    if (!localFile || uploading || document.conflict || uploadPurpose === 'reference' && (locked || references.length >= (catalog.data?.maxReferences || 4))) return
    setUploading(true); setAssetError('')
    try {
      const form = new FormData(); form.append('file', localFile)
      const result = await api.upload<{ item: { id: string; name: string } }>(`/client/projects/${encodeURIComponent(projectId)}/uploads?path=${encodeURIComponent('资产/素材')}`, form)
      if (!result.item?.id) throw new Error('上传未返回有效素材编号，请重试。')
      if (uploadPurpose === 'reference') addReference(result.item.id)
      else addItem({ assetId: result.item.id, assetProjectId: projectId, text: result.item.name })
      setLocalFile(null)
      await Promise.all([client.invalidateQueries({ queryKey: ['projects'] }), client.invalidateQueries({ queryKey: ['project-nodes'] }), client.invalidateQueries({ queryKey: ['project-search'] }), client.invalidateQueries({ queryKey: ['creation-asset-picker'] }), client.invalidateQueries({ queryKey: ['canvas-project-assets'] }), client.invalidateQueries({ queryKey: ['storage'] })])
    } catch (cause) { setAssetError(errorMessage(cause)) }
    finally { setUploading(false) }
  }
  async function download(item: CanvasItem) {
    try {
      const task = item.taskId ? await client.fetchQuery({ queryKey: ['image-task', item.taskId], queryFn: () => api.get<ImageTask>(`/client/images/tasks/${encodeURIComponent(item.taskId!)}`) }) : undefined
      const path = item.assetId ? imageSourcePath(item.assetId) : task?.results?.[0]?.downloadUrl || resultPath(task)
      if (!path) return
      await downloadAsset(path, (item.text || '图片').replace(/[\\/:*?"<>|]/g, '_'))
    }
    catch (cause) { toast.error(errorMessage(cause, '下载失败，请重试。')) }
  }
  const selectedHasImage = !!selected?.assetId || !!resultPath(selectedTask.data)
  const previewPath = preview?.assetId ? imageSourcePath(preview.assetId) : resultPath(previewTask.data)
  return <section className="image-canvas" aria-label="图片创作工作台">
    <header className="image-canvas-header"><div className="image-canvas-header-title"><h1>图片画布</h1><span className="image-canvas-save-state" aria-live="polite">{document.conflict ? '保存冲突' : document.error ? '未保存' : document.saving || document.dirty ? '正在保存' : <><Check />已保存</>}</span></div><div className="image-canvas-project-actions">{projectControls}<Button variant="outline" aria-expanded={assetsOpen} onClick={() => { setAssetsProject(projectId); setHighlightedAsset(''); setSelection([]); setAssetsOpen(value => !value) }}><FolderOpen />项目资产</Button></div><CreationModeNavigation image /></header>
    {(document.error || pendingError || pending || catalog.error) && <div className="image-canvas-notices" role="status">{document.error && <div><span>{document.conflict ? '画布已在其他页面更新，请读取最新版本。' : document.error}</span><Button variant="outline" size="sm" onClick={() => { if (document.conflict) { if (window.confirm('读取最新画布会替换本页尚未保存的修改，是否继续？')) onReload() } else void document.save() }}>{document.conflict ? '读取最新画布' : '重试保存'}</Button></div>}{(pending || pendingError) && <div><span>{pendingError || '有一笔图片提交需要核对。'}</span>{pending && <Button variant="outline" size="sm" disabled={submitting} onClick={() => { void recoverPending() }}>{submitting && <Loader2 className="animate-spin" />}恢复原请求</Button>}</div>}{catalog.error && <div><span>{errorMessage(catalog.error)}</span><Button variant="outline" size="sm" onClick={() => { void catalog.refetch() }}>重新读取模型</Button></div>}</div>}
    <div className="image-canvas-stage">
      <ReactFlow<CanvasMediaNode> nodes={nodes} nodeTypes={nodeTypes} onNodesChange={changeNodes} defaultViewport={initial.viewport} onMoveEnd={(_event, viewport) => document.setViewport(viewport)} onNodeDragStart={document.remember} nodesConnectable={false} edgesFocusable={false} nodesDraggable={!hand && !document.conflict} selectionOnDrag={!hand} panOnDrag={hand ? true : [1, 2]} panOnScroll zoomOnDoubleClick={false} minZoom={.2} maxZoom={2} onlyRenderVisibleElements deleteKeyCode={null} aria-label="图片画布" proOptions={{ hideAttribution: true }}>
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
      </ReactFlow>
      <ProjectAssets projectId={assetsProject} open={assetsOpen} disabled={document.conflict} referenceDisabled={locked || references.length >= (catalog.data?.maxReferences || 4)} highlightedId={highlightedAsset} onClose={() => setAssetsOpen(false)} onAdd={file => { addItem({ assetId: file.id, assetProjectId: assetsProject, text: file.name }); setAssetsOpen(false) }} onReference={file => { addReference(file.id); setAssetsOpen(false) }} onBrowse={() => { setAssetsOpen(false); setAssetPurpose('canvas'); setAssetPicker(true) }} onManage={() => { void navigate({ to: '/app/assets', search: { project: assetsProject } }) }} />
      {!document.value.nodes.length && <div className="image-canvas-empty"><FileImage /><p>从一张图片开始</p><Button variant="outline" onClick={() => chooseUpload('canvas')}><ImagePlus />上传图片</Button></div>}
      <div className="image-canvas-tools" aria-label="画布工具"><Button variant={hand ? 'ghost' : 'secondary'} size="icon" aria-label="选择工具" title="选择" onClick={() => setHand(false)}><MousePointer2 /></Button><Button variant={hand ? 'secondary' : 'ghost'} size="icon" aria-label="移动画布工具" title="移动画布" onClick={() => setHand(true)}><Hand /></Button><span /><Button variant="ghost" size="icon" aria-label="上传图片到画布" title="上传图片" disabled={document.conflict} onClick={() => chooseUpload('canvas')}><ImagePlus /></Button><Button variant="ghost" size="icon" aria-label="从资产添加图片" title="从资产添加" disabled={document.conflict} onClick={() => { setAssetPurpose('canvas'); setAssetPicker(true) }}><Plus /></Button><Button variant="ghost" size="icon" aria-label="添加文本" title="添加文本" disabled={document.conflict} onClick={() => { setEditingNote(''); setNote(''); setNoteOpen(true) }}><Type /></Button></div>
      <div className="image-canvas-view-tools" aria-label="画布视图"><Button variant="ghost" size="icon" aria-label="撤销画布操作" title="撤销" disabled={!document.undoCount || document.conflict} onClick={document.undo}><Undo2 /></Button><Button variant="ghost" size="icon" aria-label="重做画布操作" title="重做" disabled={!document.redoCount || document.conflict} onClick={document.redo}><Redo2 /></Button><span /><Button variant="ghost" size="icon" aria-label="缩小画布" title="缩小" onClick={() => { void flow.zoomOut() }}><ZoomOut /></Button><Button variant="ghost" size="icon" aria-label="放大画布" title="放大" onClick={() => { void flow.zoomIn() }}><ZoomIn /></Button><Button variant="ghost" size="icon" aria-label="适应全部图片" title="适应全部" onClick={() => { void fitCanvas() }}><Expand /></Button></div>
      {selected && <div className="image-canvas-selection-tools" aria-label="选中内容操作"><span>{selection.length > 1 ? `已选 ${selection.length} 项` : selected.text || '图片'}</span><Button variant="ghost" size="icon" aria-label="向左移动选中内容" title="左移" onClick={() => moveSelected(-32, 0)} disabled={document.conflict}><ArrowLeft /></Button><Button variant="ghost" size="icon" aria-label="向右移动选中内容" title="右移" onClick={() => moveSelected(32, 0)} disabled={document.conflict}><ArrowRight /></Button><Button variant="ghost" size="icon" aria-label="向上移动选中内容" title="上移" onClick={() => moveSelected(0, -32)} disabled={document.conflict}><ArrowUp /></Button><Button variant="ghost" size="icon" aria-label="向下移动选中内容" title="下移" onClick={() => moveSelected(0, 32)} disabled={document.conflict}><ArrowDown /></Button><Button variant="ghost" size="icon" aria-label="复制选中内容" title="复制" disabled={document.conflict} onClick={() => { const copies = document.value.nodes.filter(item => selection.includes(item.id)).map(item => ({ ...item, id: `node_${requestId()}`, x: item.x + 32, y: item.y + 32 })); document.setNodes(items => [...items, ...copies]); setSelection(copies.map(item => item.id)) }}><Copy /></Button>{selected.type === 'text' && <Button variant="outline" disabled={document.conflict} onClick={() => { setEditingNote(selected.id); setNote(selected.text || ''); setNoteOpen(true) }}><Type />编辑文本</Button>}{selectedHasImage && <><Button variant="ghost" size="icon" aria-label="查看选中图片" title="查看" onClick={() => setPreview(selected)}><Maximize2 /></Button><Button variant="ghost" size="icon" aria-label="下载选中图片" title="下载" onClick={() => { void download(selected) }}><Download /></Button><Button variant="outline" aria-label={selected.assetId ? "查看图片所在资产" : "保存图片到资产"} disabled={document.conflict} onClick={() => selected.assetId ? viewAsset(selected) : actionFor(selected, 'save')}>{selected.assetId ? <FolderOpen /> : <Save />}{selected.assetId ? '查看资产' : '保存到资产'}</Button><Button variant="ghost" size="icon" aria-label="将图片用作参考" title="用作参考" disabled={locked} onClick={() => actionFor(selected, 'reference')}><ImagePlus /></Button><Button variant="ghost" size="icon" aria-label="用图片生成视频" title="生成视频" disabled={document.conflict} onClick={() => actionFor(selected, 'video')}><Video /></Button></>}<Button variant="ghost" size="icon" aria-label="从画布移除选中内容" title="移除画布内容" disabled={document.conflict} onClick={removeSelected}><Trash2 /></Button></div>}
    </div>
    <div className="image-canvas-composer" data-expanded={composerExpanded}>
      <div className="image-canvas-composer-heading"><span>图片创作</span><Button variant="ghost" size="icon-sm" aria-label={composerExpanded ? '收起图片创作栏' : '展开图片创作栏'} onClick={() => setComposerExpanded(value => !value)}>{composerExpanded ? <X /> : <SlidersHorizontal />}</Button></div>
      {composerExpanded && <><div className="image-canvas-composer-content scroll-surface" role="region" aria-label="图片创作输入" tabIndex={0}><div className="image-canvas-prompt"><PromptEditor ref={promptRef} id="image-prompt" label="图片描述" value={draft.prompt} onChange={prompt => document.setDraft({ prompt })} disabled={locked} maxLength={4000} onAddReference={() => chooseUpload('reference')} mentions={references.map((reference, index) => ({ id: `${reference.type}:${reference.id}`, label: `图片 ${index + 1}`, text: `@图片${index + 1}` }))} /></div>
        {!!references.length && <div className="image-canvas-references" aria-label="参考图片">{references.map((reference, index) => <div className="image-canvas-reference" key={`${reference.type}:${reference.id}`}><AssetImage path={reference.type === 'asset' ? imageSourcePath(reference.id) : `/client/uploads/${encodeURIComponent(reference.id)}`} name={`参考图片 ${index + 1}`} /><Button variant="secondary" size="icon-sm" aria-label={`移除参考图片 ${index + 1}`} disabled={locked} onClick={() => document.setDraft({ prompt: removePictureMention(draft.prompt, index), sourceMeta: { refs: references.filter((_item, at) => at !== index) } })}><X /></Button></div>)}</div>}
        {!!references.length && model && !model.supportsReference && <div className="image-canvas-choice-message" role="status"><span>当前模型仅支持文生图</span><Button variant="ghost" size="sm" disabled={locked} onClick={() => document.setDraft({ prompt: invalidatePictureMentions(draft.prompt), sourceMeta: { refs: [] } })}>清空参考图</Button></div>}
        {mentionError && <p className="image-canvas-error" role="alert">{mentionError}</p>}
        {model && !pricedSelection && <p className="image-canvas-composer-message" role="status">原尺寸或画质未开放，请重新选择图片参数。</p>}
        {(!catalog.data?.available && !catalog.isPending || estimateError) && <p className="image-canvas-composer-message" role={estimateError ? 'alert' : undefined}>{estimateError || catalog.data?.reason || '图片模型尚未开放，请联系管理员配置。'}</p>}
        <div className="image-canvas-composer-controls">
          <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" aria-label="添加参考图片" disabled={locked || references.length >= (catalog.data?.maxReferences || 4)}><ImagePlus />参考图<ChevronDown /></Button></DropdownMenuTrigger><DropdownMenuContent align="start"><DropdownMenuItem onSelect={() => chooseUpload('reference')}><Upload />上传参考图</DropdownMenuItem><DropdownMenuItem onSelect={() => { setAssetPurpose('reference'); setAssetPicker(true) }}><FolderOpen />从资产选择</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
          <Button type="button" variant="ghost" size="icon" aria-label="插入图片引用" disabled={locked} onClick={() => promptRef.current?.insertMention()}><AtSign /></Button>
          <div className="image-canvas-model-field">
            <Label htmlFor="image-model" className="sr-only">图片模型</Label>
            <Select value={model?.id || ''} onValueChange={modelId => { const choice = catalog.data?.models.find(item => item.id === modelId); const first = choice?.prices.find(price => price.pricePerImage > 0); document.setDraft({ modelId, size: first?.size || '', quality: first?.quality || '' }) }} disabled={locked || !catalog.data?.models.length}>
              <SelectTrigger id="image-model" className="image-canvas-model-select"><SelectValue placeholder={catalog.isPending ? '正在读取模型' : draft.modelId ? '原模型未开放，请重新选择' : '暂无可用模型'}>{model?.name}</SelectValue></SelectTrigger>
              <SelectContent>{catalog.data?.models.map(item => <SelectItem key={item.id} value={item.id} textValue={item.name}><span>{item.name}</span><span className="image-canvas-model-price">{modelPrice(item)}</span></SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Button variant="secondary" onClick={() => setParameters(true)} disabled={locked || !model}><SlidersHorizontal /><span>{size ? size.replace('x', ' × ') : '尺寸'} · {qualityName[quality] || quality || '画质'}</span></Button>

        </div>
      </div>
          <div className="image-canvas-composer-actions"><Button variant="outline" disabled={!canGenerate || estimating} onClick={() => { void estimatePrice() }}>{estimating ? <Loader2 className="animate-spin" /> : <RefreshCw />}预估费用</Button><Button disabled={!canGenerate || !hasQuote} onClick={() => setConfirm(true)}>{hasQuote ? `¥${Number(estimate!.billing.estimatedTotal).toFixed(2)} · 生成` : '生成图片'}<ArrowRight /></Button></div>
      </>}
    </div>
    <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={chooseFile} className="sr-only" aria-label={uploadPurpose === 'reference' ? '选择参考图片文件' : '选择画布图片文件'} />
    <AssetPicker key={`${projectId}:${assetPurpose}`} open={assetPicker} onOpenChange={setAssetPicker} onSelect={selectAsset} initialProjectId={projectId} title={assetPurpose === 'canvas' ? '添加项目资产到画布' : '选择参考图片'} allowAllImages={assetPurpose === 'canvas'} />
    <Dialog open={parameters} onOpenChange={setParameters}><DialogContent><DialogHeader><DialogTitle>图片参数</DialogTitle></DialogHeader><div className="image-canvas-parameter-fields"><div><Label htmlFor="image-size">图片尺寸</Label><Select value={size} onValueChange={value => document.setDraft({ size: value, quality: model?.prices.some(price => price.size === value && price.quality === quality && price.pricePerImage > 0) ? quality : model?.prices.find(price => price.size === value && price.pricePerImage > 0)?.quality || '' })} disabled={locked}><SelectTrigger id="image-size"><SelectValue placeholder="选择尺寸" /></SelectTrigger><SelectContent>{pricedSizes.map(value => <SelectItem key={value} value={value}>{value.replace('x', ' × ')}</SelectItem>)}</SelectContent></Select></div><div><Label htmlFor="image-quality">画质</Label><Select value={quality} onValueChange={value => document.setDraft({ quality: value })} disabled={locked}><SelectTrigger id="image-quality"><SelectValue placeholder="选择画质" /></SelectTrigger><SelectContent>{pricedQualities.map(value => <SelectItem key={value} value={value}>{qualityName[value] || value}</SelectItem>)}</SelectContent></Select></div></div><DialogFooter><Button onClick={() => setParameters(false)}>完成</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={confirm} onOpenChange={value => { if (!submitting) setConfirm(value) }}><DialogContent><DialogHeader><DialogTitle>确认生成图片</DialogTitle><DialogDescription>本次生成1张图片，提交后预扣费用，确认失败后退款。</DialogDescription></DialogHeader><div className="image-canvas-confirm-summary"><p>{model?.name}</p><p>{size.replace('x', ' × ')} · {qualityName[quality] || quality}</p><p className="image-canvas-confirm-prompt">{draft.prompt}</p><strong>¥{hasQuote ? Number(estimate!.billing.estimatedTotal).toFixed(2) : '—'}</strong>{pendingError && <p role="alert">{pendingError}</p>}</div><DialogFooter><Button variant="outline" disabled={submitting} onClick={() => setConfirm(false)}>取消</Button><Button disabled={!canGenerate || !hasQuote || submitting} onClick={() => { void submit() }}>{submitting && <Loader2 className="animate-spin" />}确认生成</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={!!preview} onOpenChange={value => { if (!value) setPreview(null) }}><DialogContent className="image-canvas-preview"><DialogHeader><DialogTitle>{preview?.text || '图片预览'}</DialogTitle></DialogHeader>{previewPath ? <div className="image-canvas-preview-media"><AssetImage path={previewPath} name={preview?.text || '图片'} /></div> : <p role="status">图片尚未就绪</p>}<DialogFooter>
      <Button variant="outline" disabled={!previewPath || document.conflict} onClick={() => { if (!preview) return; setPreview(null); if (preview.assetId) viewAsset(preview); else actionFor(preview, 'save') }}>{preview?.assetId ? <FolderOpen /> : <Save />}{preview?.assetId ? '查看资产' : '保存到资产'}</Button>
      <Button variant="outline" disabled={!previewPath || locked} onClick={() => { if (!preview) return; setPreview(null); actionFor(preview, 'reference') }}><ImagePlus />用作参考</Button>
      <Button disabled={!previewPath} onClick={() => { if (preview) void download(preview) }}><Download />下载图片</Button>
    </DialogFooter></DialogContent></Dialog>
    <Dialog open={noteOpen} onOpenChange={setNoteOpen}><DialogContent><DialogHeader><DialogTitle>{editingNote ? '编辑文本' : '添加文本'}</DialogTitle></DialogHeader><Label htmlFor="canvas-note">文本内容</Label><Textarea id="canvas-note" value={note} maxLength={2000} onChange={event => setNote(event.target.value)} /><DialogFooter><Button variant="outline" onClick={() => setNoteOpen(false)}>取消</Button><Button disabled={!note.trim() || document.conflict} onClick={() => { if (editingNote) document.setNodes(items => items.map(item => item.id === editingNote ? { ...item, text: note.trim() } : item)); else addItem({ type: 'text', text: note.trim(), height: 180 }); setNoteOpen(false) }}>{editingNote ? '保存文本' : '添加'}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={!!fromAsset && importDismissed !== fromAsset && !fromTask} onOpenChange={value => { if (!value) dismissAssetImport() }}><DialogContent><DialogHeader><DialogTitle>{assetAction === 'reference' ? '将资产用作参考图片' : '添加资产到画布'}</DialogTitle></DialogHeader>
      {incomingAssets.error ? <PageError error={incomingAssets.error} retry={() => { void incomingAssets.refetch() }} /> : incomingAssets.isPending ? <p role="status">正在读取项目图片…</p> : incomingAsset ? <><p className="image-canvas-file-name">{incomingAsset.name}</p><div className="creation-image-import"><AssetImage path={incomingAsset.url || imageSourcePath(incomingAsset.id)} name={incomingAsset.name} /></div></> : <p role="alert">这个项目中没有可用的对应图片，请重新从资产库选择。</p>}
      <DialogFooter><Button variant="outline" onClick={dismissAssetImport}>取消</Button><Button disabled={!incomingAsset || document.conflict || assetAction === 'reference' && (locked || /\.gif$/i.test(incomingAsset?.name || '') || references.length >= (catalog.data?.maxReferences || 4))} onClick={importAsset}>{assetAction === 'reference' ? '确认用作参考' : '添加到画布'}</Button></DialogFooter>
    </DialogContent></Dialog>
    <Dialog open={!!saveAction} onOpenChange={value => { if (!savingAsset && !value) setSaveAction(null) }}><DialogContent><DialogHeader><DialogTitle>{saveAction?.action === 'reference' ? '保存图片并用作参考' : saveAction?.action === 'video' ? '保存图片并创作视频' : '保存图片到资产'}</DialogTitle><DialogDescription>保存到当前项目，图片将计入资产存储空间。</DialogDescription></DialogHeader>{assetError && <p className="image-canvas-error" role="alert">{assetError}</p>}<DialogFooter><Button variant="outline" disabled={savingAsset} onClick={() => setSaveAction(null)}>取消</Button><Button disabled={savingAsset} onClick={() => { void saveAsset() }}>{savingAsset && <Loader2 className="animate-spin" />}确认保存</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={!!localFile} onOpenChange={value => { if (!uploading && !value) setLocalFile(null) }}><DialogContent><DialogHeader><DialogTitle>{uploadPurpose === 'reference' ? '上传参考图片' : '上传图片到画布'}</DialogTitle><DialogDescription>{uploadPurpose === 'reference' ? '保存到当前项目素材，用作生成参考。' : '图片将保存到当前项目素材，计入资产存储空间。'}</DialogDescription></DialogHeader>{localPreview && <div className="image-canvas-upload-preview"><img src={localPreview} alt={localFile?.name || '待上传图片'} /></div>}<p className="image-canvas-file-name">{localFile?.name}</p>{assetError && <p className="image-canvas-error" role="alert">{assetError}</p>}<DialogFooter><Button variant="outline" disabled={uploading} onClick={() => setLocalFile(null)}>取消</Button><Button disabled={uploading || document.conflict || uploadPurpose === 'reference' && (locked || references.length >= (catalog.data?.maxReferences || 4))} onClick={() => { void uploadFile() }}>{uploading && <Loader2 className="animate-spin" />}{uploadPurpose === 'reference' ? '上传并用作参考' : '上传并添加'}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={!!fromTask && restoreDismissed !== fromTask} onOpenChange={value => { if (!value) setRestoreDismissed(fromTask) }}><DialogContent><DialogHeader><DialogTitle>使用原图片参数</DialogTitle><DialogDescription>应用后会替换当前提示词、模型、尺寸和参考图，请重新预估。</DialogDescription></DialogHeader>{original.error ? <PageError error={original.error} retry={() => { void original.refetch() }} /> : <p>{original.data?.prompt || '正在读取任务…'}</p>}<DialogFooter><Button variant="outline" onClick={() => setRestoreDismissed(fromTask)}>保留当前参数</Button><Button disabled={locked || !original.data?.imageParams} onClick={() => { const task = original.data!; document.setDraft({ prompt: task.prompt || '', modelId: task.imageParams.modelId, size: task.imageParams.size, quality: task.imageParams.quality, sourceMeta: task.imageParams.sourceMeta }); if (!document.value.nodes.some(item => item.taskId === task.id)) addItem({ taskId: task.id, text: task.title }); setRestoreDismissed(fromTask) }}>应用原参数</Button></DialogFooter></DialogContent></Dialog>
  </section>
}

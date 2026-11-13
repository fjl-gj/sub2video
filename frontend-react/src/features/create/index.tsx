import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import axios from 'axios'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useSidebar } from '@/components/ui/sidebar'
import { ArrowRight, AtSign, Loader2, Music2, Plus, RefreshCw, X, Type, Images, Image } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage, isDefiniteRejection } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { getAuthSession } from '@/lib/auth-session'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { PromptEditor, type PromptEditorHandle, type PromptMention } from '@/components/ui/prompt-editor'
import { invalidatePictureMentions, pictureMentionError, removePictureMention } from '@/lib/prompt-mentions'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { ProjectList } from '@/features/library/types'
import { useDraft } from './use-draft'
import { clearPending, loadPending, requestId, savePending, type Pending } from './pending'
import { AssetPicker } from './asset-picker'
import { CreationPreferences } from './preferences'
import { CreationMaterials } from './materials'
import { PromptTemplates } from './prompt-templates'
import { RestoreTask, type RestoreTaskData } from './restore-task'
import { RestoreImageReference } from './restore-image-reference'
import { CreationModeNavigation } from './mode-navigation'
import { incomingCanvasContext, newVideoContext, validContextId } from './canvas-context'
import type { Catalog, DraftImage, Estimate, InputType, Options, Source, TaskPayload } from './types'
import './create.css'

export default function CreatePage() {
  const auth = useAuth()
  const navigate = useNavigate()
  const client = useQueryClient()
  const { setOpenMobile } = useSidebar()
  const local = useDraft(auth.user?.id, () => setOpenMobile(false))
  const { draft } = local
  const catalog = useQuery({ queryKey: ['creation-catalog'], queryFn: () => api.get<Catalog>('/client/create/catalog') })
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectList>('/client/projects', { trashed: false }) })
  const modes = catalog.data?.modes.filter(item => item.inputType !== 'unsupported') || []
  const mode = modes.find(item => item.id === draft.modeId) || modes[0]
  const models = catalog.data?.models.filter(item => item.inputTypes.includes(mode?.inputType || '')) || []
  const modelId = models.some(item => item.id === draft.modelId) ? draft.modelId : undefined
  const [retainedSettings, setRetainedSettings] = useState<{ value: Options; duration: number; resolution: string; ratio: string; generateAudio: boolean } | null>(null)
  const options = useQuery({
    queryKey: ['creation-options', mode?.id, modelId],
    queryFn: () => api.get<Options>('/client/create/options', { modeId: mode?.id, modelId }),
    enabled: !!mode?.id && local.ready,
    placeholderData: previous => previous,
  })
  const settings = options.data || retainedSettings?.value
  const parametersReady = options.isSuccess && !options.isPlaceholderData && !options.isFetching
  const retained = options.isPlaceholderData || !options.data ? retainedSettings : null
  const duration = retained ? retained.duration : settings?.durations.includes(draft.duration) ? draft.duration : settings?.defaultDuration || settings?.durations[0] || 0
  const resolution = retained ? retained.resolution : settings?.resolutions.includes(draft.resolution) ? draft.resolution : settings?.defaultResolution || settings?.resolutions[0] || ''
  const ratio = retained ? retained.ratio : settings?.aspectRatios.includes(draft.ratio) ? draft.ratio : settings?.aspectRatios[0] || ''
  const generateAudio = retained ? retained.generateAudio : !!settings?.supportsGeneratedAudio && draft.generateAudio
  function update(patch: Partial<typeof draft>) {
    if (settings && (patch.modeId !== undefined && patch.modeId !== mode?.id || patch.modelId !== undefined && patch.modelId !== draft.modelId)) {
      setRetainedSettings({ value: settings, duration, resolution, ratio, generateAudio })
    }
    local.update(patch)
  }
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  const [estimateError, setEstimateError] = useState('')
  const [estimating, setEstimating] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [pendingError, setPendingError] = useState('')
  const [pendingReady, setPendingReady] = useState(false)
  const [pickerIndex, setPickerIndex] = useState<number | null>(null)
  const search = new URLSearchParams(window.location.search)
  const fromTask = search.get('fromTask') || ''
  const fromImage = search.get('fromImage') || ''
  const incomingContext = incomingCanvasContext(search)
  const requestedProject = !fromTask && !fromImage ? validContextId(search.get('project')) : undefined
  const preferredProject = requestedProject || draft.projectId
  const projectId = projects.data?.items.some(project => project.id === preferredProject) ? preferredProject! : projects.data?.currentProjectId || projects.data?.items[0]?.id || ''
  const canvasContext = draft.canvasContext?.projectId === projectId ? draft.canvasContext : undefined
  const quickImageInput = useRef<HTMLInputElement>(null)
  const promptRef = useRef<PromptEditorHandle>(null)
  const assetPickerTrigger = useRef<HTMLElement | null>(null)
  const estimateSequence = useRef(0)
  const active = useRef(true)
  const locked = submitting || !local.ready || local.conflict || !pendingReady
  const imageCount = draft.images.filter(Boolean).length
  const materialsReady = mode?.inputType === 'text' || (mode?.inputType === 'first_last'
    ? !!draft.images[0] && !!draft.images[1]
    : imageCount >= (settings?.minImages || 1) && imageCount <= (settings?.maxImages || 9))
  const promptMentions: PromptMention[] = mode?.inputType === 'text' ? [] : draft.images.flatMap((file, index) => file ? [{ id: `picture-${index + 1}`, label: `图片${index + 1} · ${file.name}`, text: `@图片${index + 1}` }] : [])
  const mentionError = pictureMentionError(draft.prompt, mode?.inputType === 'text' ? [] : draft.images.flatMap((file, index) => file ? [index + 1] : []))
  const canEstimate = parametersReady && !!mode?.enabled && !!settings && !!duration && !!resolution && !!ratio && materialsReady && !mentionError
  const fingerprint = JSON.stringify([
    projectId, canvasContext, mode?.id, modelId, duration, resolution, ratio, generateAudio,
    draft.images.map(file => file instanceof File ? [file.name, file.size, file.lastModified] : file ? [file.type, file.id] : null),
    draft.audio instanceof File ? [draft.audio.name, draft.audio.size, draft.audio.lastModified] : draft.audio ? [draft.audio.type, draft.audio.id] : null,
  ])
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => {
    const userId = auth.user?.id
    if (!userId) return
    let cancelled = false
    const read = () => { void loadPending(userId)
      .then(value => { if (!cancelled) { setPending(value); setPendingError('') } })
      .catch(error => { if (!cancelled) setPendingError(errorMessage(error)) })
      .finally(() => { if (!cancelled) setPendingReady(true) }) }
    read()
    const changed = (event: StorageEvent) => {
      if (event.key !== 'sub2video.pending-creation.' + userId) return
      estimateSequence.current++
      setConfirm(false)
      setEstimate(null)
      setEstimateError('')
      setEstimating(false)
      setSubmitError('另一个页面已处理生成提交，请先查看任务记录，确认结果后重新预估。')
      read()
    }
    window.addEventListener('storage', changed)
    return () => { cancelled = true; window.removeEventListener('storage', changed) }
  }, [auth.user?.id])
  useEffect(() => { estimateSequence.current++; setEstimate(null); setEstimateError(''); setEstimating(false) }, [fingerprint])

  function sourceMeta(real?: Source[]) {
    const references = real || draft.images.filter(Boolean).map((file, index): Source =>
      file && !(file instanceof File) ? { type: file.type, id: file.id } : { type: 'upload', id: 'local-preview-' + index })
    const meta: NonNullable<TaskPayload['sourceMeta']> = mode?.inputType === 'first_last'
      ? { first: references[0], last: references[1] }
      : mode?.inputType === 'multi_image' ? { refs: references } : {}
    if (generateAudio && draft.audio) meta.audio = { type: draft.audio instanceof File ? 'upload' : draft.audio.type, id: draft.audio instanceof File ? 'local-preview-audio' : draft.audio.id }
    return meta
  }
  function parameters(): Omit<TaskPayload, 'title' | 'prompt'> {
    return { ...(projectId ? { projectId } : {}), ...(canvasContext ? { canvasContext } : {}), modeId: mode!.id, modelId, durationSec: duration, resolution, aspectRatio: ratio, generateAudio, sourceMeta: sourceMeta() }
  }
  async function getEstimate() {
    if (!canEstimate || locked) return
    const sequence = ++estimateSequence.current
    setEstimating(true); setEstimateError('')
    try {
      const result = await api.post<Estimate>('/client/tasks/estimate', parameters())
      if (active.current && sequence === estimateSequence.current) setEstimate(result)
    } catch (error) {
      if (active.current && sequence === estimateSequence.current) setEstimateError(errorMessage(error))
    } finally {
      if (active.current && sequence === estimateSequence.current) setEstimating(false)
    }
  }
  async function submit(recover = false) {
    if (!auth.user || submitting || !pendingReady) return
    if (!recover && locked) {
      setSubmitError('草稿状态已变化，请读取最新草稿后重新确认。')
      setConfirm(false)
      return
    }
    const userId = auth.user.id
    const sessionId = getAuthSession().id
    const assertSession = () => { if (getAuthSession().id !== sessionId) throw new Error('登录账号已变化，请在当前账号下重新操作。') }
    setSubmitting(true); setSubmitError(''); setConfirm(false)
    let request = pending
    try {
      if (!recover) {
        const persisted = await loadPending(userId)
        assertSession()
        if (persisted) { setPending(persisted); throw new Error('请先核对上次提交，避免创建重复任务。') }
        if (pending || pendingError) throw new Error('请先核对上次提交，避免创建重复任务。')
        if (!estimate?.available || !canEstimate || !draft.prompt.trim()) throw new Error('请先准备素材、填写提示词并预估费用。')
        const references: Source[] = []
        if (mode?.inputType !== 'text') for (const file of draft.images.filter((item): item is NonNullable<DraftImage> => !!item)) {
          if (!(file instanceof File)) { references.push({ type: file.type, id: file.id }); continue }
          const form = new FormData(); form.append('file', file)
          const uploaded = await api.upload<{ id: string }>('/client/uploads', form)
          assertSession()
          if (typeof uploaded.id !== 'string' || !uploaded.id.trim()) throw new Error('图片上传未返回有效编号，请重新上传。')
          references.push({ type: 'upload', id: uploaded.id })
        }
        const meta = sourceMeta(references)
        const referenceAudio = draft.audio
        if (generateAudio && referenceAudio) {
          if (referenceAudio instanceof File) {
            const form = new FormData(); form.append('file', referenceAudio)
            const uploaded = await api.upload<{ id: string }>('/client/uploads/reference-audio', form)
            assertSession()
            if (typeof uploaded.id !== 'string' || !uploaded.id.trim()) throw new Error('音频上传未返回有效编号，请重新上传。')
            meta.audio = { type: 'upload', id: uploaded.id }
          } else meta.audio = { type: referenceAudio.type, id: referenceAudio.id }
        }
        request = { requestId: requestId(), payload: { ...parameters(), title: draft.prompt.trim().slice(0, 36), prompt: draft.prompt.trim(), sourceMeta: meta } }
        await savePending(userId, request); setPending(request)
      }
      if (!request) throw new Error('没有可恢复的提交记录。')
      assertSession()
      const result = await api.post<{ task: { id: string; projectId?: string; canvasContext?: TaskPayload['canvasContext'] } }>('/client/tasks', request.payload, { headers: { 'Idempotency-Key': request.requestId } })
      assertSession()
      if (!result?.task || typeof result.task.id !== 'string' || !result.task.id.trim()) throw new Error('生成服务未返回有效任务编号，请使用原请求核对结果。')
      await clearPending(userId, request.requestId); setPending(null); assertSession()
      await Promise.all([client.invalidateQueries({ queryKey: ['wallet'] }), client.invalidateQueries({ queryKey: ['auth-user'] }), client.invalidateQueries({ queryKey: ['tasks'] })])
      toast.success('任务已创建，正在等待生成。')
      await local.flush().catch(() => { toast.warning('任务已创建，本地草稿暂未保留。') })
      const returnContext = result.task.canvasContext || request.payload.canvasContext
      if (request.payload.projectId) await client.invalidateQueries({ queryKey: ['canvas-project-tasks', request.payload.projectId] })
      if (returnContext) {
        await client.invalidateQueries({ queryKey: ['image-canvas', returnContext.projectId] })
        update({ canvasContext: undefined })
      }
      assertSession(); await navigate(returnContext ? { to: '/app/create/image', search: { project: returnContext.projectId, focusTask: result.task.id } } : { to: '/app/tasks/' + encodeURIComponent(result.task.id) })
    } catch (error) {
      if (request && axios.isAxiosError(error) && error.response?.status === 409 && error.response.data?.code === 'TASK_REMOVED') {
        try {
          await clearPending(userId, request.requestId)
          setPending(null); setPendingError(''); setEstimate(null)
          setSubmitError('原任务已删除，原请求已核对；财务记录保留，可重新创作。')
        } catch (cause) { setSubmitError(errorMessage(cause)) }
        return
      }
      if (request && !recover && isDefiniteRejection(error)) { await clearPending(userId, request.requestId); setPending(null) }
      else if (getAuthSession().id === sessionId) {
        try { setPending(await loadPending(userId)) } catch { setPendingError('提交记录无法读取，请先核对任务列表。') }
      }
      setSubmitError(errorMessage(error))
    } finally { setSubmitting(false) }
  }
  function chooseAudio(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (file) {
      if (file.size > 50 * 1024 * 1024 || !/\.(mp3|wav|flac)$/i.test(file.name)) toast.error('请选择 50 MB 以内的 MP3、WAV 或 FLAC 音频。')
      else update({ audio: file })
    }
    event.target.value = ''
  }
  function applyOriginalTask(task: RestoreTaskData) {
    const originalMode = modes.find(item => item.id === task.modeId) || modes.find(item => item.name === task.mode)
    if (!originalMode?.enabled) throw new Error('原创作模式当前不可用，请重新选择可用模式。')
    const asImage = (source: Source | undefined, name: string): DraftImage => !source ? null : source.type === 'upload'
      ? { type: 'upload', id: source.id, name, url: '/api/v1/client/uploads/' + encodeURIComponent(source.id) }
      : { type: 'asset', id: source.id, name, url: '/api/v1/client/assets/' + encodeURIComponent(source.id) }
    const images: DraftImage[] = originalMode.inputType === 'first_last'
      ? [asImage(task.sourceMeta?.first, '原首帧'), asImage(task.sourceMeta?.last, '原尾帧')]
      : originalMode.inputType === 'multi_image' ? (task.sourceMeta?.refs || []).map((source, index) => asImage(source, '原参考图 ' + (index + 1))) : []
    const restoredProject = incomingContext?.projectId || task.projectId || projectId
    update({ projectId: restoredProject, canvasContext: incomingContext || (task.canvasContext && restoredProject ? newVideoContext(restoredProject, task.canvasContext) : undefined), modeId: originalMode.id, modelId: task.modelId || '', prompt: task.prompt || '', duration: task.durationSeconds || task.durationSec || 0,
      resolution: task.resolution || '', ratio: task.aspectRatio || '', generateAudio: !!task.generateAudio, images,
      audio: asImage(task.sourceMeta?.audio, '原参考音频') })
    setEstimate(null); toast.success('已恢复原参数，请检查素材并重新预估。')
  }
  const pickAsset = (index: number) => {
    if (locked) return
    assetPickerTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setPickerIndex(index)
  }
  function changeMaterial(index: number, image: DraftImage) {
    if (locked || !Number.isInteger(index) || index < 0) return
    if (mode?.inputType === 'first_last') {
      if (index > 1) return
      const images = [...draft.images]
      images[index] = image
      update({ images, ...(!image ? { prompt: removePictureMention(draft.prompt, index, false) } : {}) })
    } else if (mode?.inputType === 'multi_image') {
      if (index > draft.images.length) return
      if (image && !draft.images[index] && imageCount >= (settings?.maxImages || 1)) return
      const images = [...draft.images]
      if (image) images[index] = image
      else images.splice(index, 1)
      update({ images, ...(!image ? { prompt: removePictureMention(draft.prompt, index) } : {}) })
    }
  }


  function changeMode(next: Catalog['modes'][number]) {
    if (locked || !next.enabled || next.id === mode?.id) return
    update({ modeId: next.id, modelId: '', prompt: invalidatePictureMentions(draft.prompt), images: [], audio: null, generateAudio: false, duration: 0, resolution: '', ratio: '' })
    setEstimate(null)
  }
  function availableReferenceSlot() {
    const nextMode = mode?.inputType === 'text'
      ? modes.find(item => item.enabled && item.inputType === 'multi_image') || modes.find(item => item.enabled && item.inputType === 'first_last')
      : mode
    if (locked || !nextMode?.enabled) {
      toast.error('当前图片创作能力暂不可用，请稍后再试。')
      return null
    }
    const images = nextMode.id === mode?.id ? [...draft.images] : []
    const limit = nextMode.inputType === 'first_last' ? 2 : nextMode.id === mode?.id ? settings?.maxImages || 9 : 9
    const emptyIndex = images.findIndex(image => !image)
    const index = nextMode.inputType === 'first_last' ? !images[0] ? 0 : !images[1] ? 1 : -1 : emptyIndex >= 0 ? emptyIndex : images.length
    if (index < 0 || images.filter(Boolean).length >= limit) {
      toast.message('参考图片已满，可先移除或更换已有图片。')
      return null
    }
    return { nextMode, images, index }
  }
  function addReferenceImage(file: File | undefined) {
    if (!file) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) {
      toast.error('请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。')
      return
    }
    const slot = availableReferenceSlot()
    if (!slot) return
    slot.images[slot.index] = file
    update(slot.nextMode.id === mode?.id ? { images: slot.images } : { modeId: slot.nextMode.id, modelId: '', images: slot.images, audio: null, generateAudio: false, duration: 0, resolution: '', ratio: '' })
  }
  function applyTemplate(inputType: Exclude<InputType, 'unsupported'>, prompt: string) {
    if (locked || pending || pendingError) throw new Error('请先读取最新草稿或核对尚未完成的提交。')
    const nextMode = modes.find(item => item.inputType === inputType && item.enabled)
    if (!nextMode) {
      throw new Error('模板所需的创作模式当前不可用，请选择其他模板。')
    }
    const sameMode = nextMode.id === mode?.id
    update({ prompt, modeId: nextMode.id, ...(sameMode ? {} : { modelId: '', images: [], audio: null, generateAudio: false, duration: 0, resolution: '', ratio: '' }) })
    setEstimate(null)
    setSubmitError('')
    toast.success('模板已带入草稿，请准备素材并重新预估。')
  }

  return <div className="creation-page">
    <div className="creation-heading">
      <CreationModeNavigation projectId={projectId} />
      <h1>视频创作</h1>
      <div className="creation-project-field"><Label className="sr-only" htmlFor="video-project">视频项目</Label><Select value={projectId} disabled={locked || projects.isPending} onValueChange={value => { const url = new URL(window.location.href); url.searchParams.delete('project'); window.history.replaceState(window.history.state, '', url.pathname + url.search); update({ projectId: value, canvasContext: undefined }) }}><SelectTrigger id="video-project"><SelectValue placeholder="选择项目" /></SelectTrigger><SelectContent>{projects.data?.items.map(project => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}</SelectContent></Select>{canvasContext && <Button size="sm" variant="ghost" asChild><Link to="/app/create/image" search={{ project: projectId }}>返回来源画布</Link></Button>}</div>
    </div>
    {catalog.error && <PageError error={catalog.error} retry={() => { void catalog.refetch() }} />}
    {(local.error || local.conflict) && <Alert><AlertTitle>{local.conflict ? '草稿已在其他页面更新' : '草稿暂未保留'}</AlertTitle><AlertDescription><p>{local.conflict ? '读取最新草稿后继续编辑，避免覆盖另一个页面的修改。' : local.error}</p><Button size="sm" variant="outline" onClick={() => { void local.reload() }}>读取最新草稿</Button></AlertDescription></Alert>}
    {(pending || pendingError) && <Alert><AlertTitle>有一笔提交需要核对</AlertTitle><AlertDescription><p>{pendingError || '上次请求可能已经创建任务。使用原请求核对，不会重复扣费。'}</p><div className="flex flex-wrap gap-2">{pending && <Button size="sm" onClick={() => { void submit(true) }} disabled={submitting}>核对原请求</Button>}<Button size="sm" variant="outline" asChild><Link to="/app/tasks">查看任务</Link></Button></div></AlertDescription></Alert>}

    <section className="creation-composer" aria-label="镜头编辑器" aria-busy={catalog.isPending || options.isFetching || !local.ready}>
      <fieldset disabled={locked} className="creation-editor-fields">
        <PromptEditor ref={promptRef} id="prompt" label="画面描述" value={draft.prompt} onChange={value => update({ prompt: value })} placeholder="描述画面、动作和镜头运动…" disabled={locked} maxLength={4000} mentions={promptMentions} onDropFile={addReferenceImage} onAddReference={() => quickImageInput.current?.click()} />
        {generateAudio && draft.audio && <div className="creation-attached-audio"><Music2 aria-hidden="true" /><span>{draft.audio.name}</span><Button type="button" size="icon" variant="ghost" aria-label="移除参考音频" onClick={() => update({ audio: null })}><X /></Button></div>}
        <div className="creation-composer-toolbar">
          <div className="creation-modes" role="tablist" aria-label="创作模式">{modes.map(item => {
              const Icon = item.inputType === 'text' ? Type : item.inputType === 'first_last' ? Image : Images
              return <button key={item.id} type="button" role="tab" title={item.name} aria-selected={mode?.id === item.id} disabled={!item.enabled || locked} onClick={() => changeMode(item)}><Icon aria-hidden="true" /><span>{item.inputType === 'first_last' ? '首尾帧' : item.inputType === 'multi_image' ? '多图参考' : '文生视频'}</span></button>
          })}</div>
          <div className="creation-tools">
            <Button type="button" size="icon" variant="ghost" aria-label="添加本地参考图片" title="添加参考图片" disabled={locked} onClick={() => quickImageInput.current?.click()}><Plus /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label="插入图片引用" title="插入图片引用" disabled={locked} onClick={() => promptRef.current?.insertMention()}><AtSign /></Button>
            {(mode?.inputType === 'first_last' || mode?.inputType === 'multi_image') && <CreationMaterials key={mode.inputType} inputType={mode.inputType} images={draft.images} maxImages={mode.inputType === 'first_last' ? 2 : settings?.maxImages || 1} disabled={locked} onChange={changeMaterial} onAssetPick={pickAsset} />}
            <input ref={quickImageInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label="添加本地参考图" className="sr-only" tabIndex={-1} disabled={locked} onChange={event => { addReferenceImage(event.target.files?.[0]); event.target.value = '' }} />
          </div>
          <CreationPreferences catalog={catalog.data} models={models} modelId={modelId} settings={settings} duration={duration} resolution={resolution} ratio={ratio} generateAudio={generateAudio} audioName={draft.audio?.name} disabled={locked || !settings} parametersReady={parametersReady} parametersPending={options.isFetching} update={update} onAudioChange={chooseAudio} />
        </div>
      </fieldset>
      {(catalog.isPending || options.isPending && mode && !settings || !local.ready) && <p role="status" className="sr-only">正在读取创作能力与草稿…</p>}
      {options.error && <div className="creation-inline-error"><PageError error={options.error} retry={() => { void options.refetch() }} /></div>}
      {mentionError && <p role="alert" className="creation-inline-error">{mentionError}</p>}
      {estimateError && <p role="alert" className="creation-inline-error">{estimateError}</p>}
      {submitError && <p role="alert" className="creation-inline-error">{submitError}</p>}
      <div className="creation-submit-bar">
        <div className="creation-price" data-estimated={!!estimate}>{estimate && <span>预计费用</span>}<strong>{estimate ? '¥ ' + estimate.billing.estimatedTotal.toFixed(2) : '等待预估'}</strong></div>
        <div className="creation-submit-actions"><Button variant="outline" size="lg" disabled={!canEstimate || estimating || locked} onClick={() => { void getEstimate() }}>{estimating ? <Loader2 className="animate-spin" /> : <RefreshCw />}预估费用</Button><Button size="lg" disabled={!canEstimate || !estimate?.available || !draft.prompt.trim() || locked || !!pending || !!pendingError} onClick={() => setConfirm(true)}>{submitting && <Loader2 className="animate-spin" />}生成视频<ArrowRight /></Button></div>
      </div>
    </section>
    <div className="creation-support">
      <PromptTemplates disabled={locked || !!pending || !!pendingError || !catalog.data} onApply={applyTemplate} />
    </div>
    <AssetPicker open={pickerIndex !== null} onOpenChange={open => { if (!open) setPickerIndex(null) }} onCloseAutoFocus={event => {
      event.preventDefault()
      const trigger = assetPickerTrigger.current
      assetPickerTrigger.current = null
      if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus()
    }} onSelect={asset => { if (pickerIndex === null) return; changeMaterial(pickerIndex, asset); setPickerIndex(null) }} />
    <RestoreTask taskId={fromTask} blocked={locked || !!pending || !!pendingError || !catalog.data} onApply={applyOriginalTask} />
    <RestoreImageReference assetId={fromTask ? '' : fromImage} blocked={locked || !!pending || !!pendingError || !catalog.data || !modes.some(item => item.enabled && item.inputType === 'multi_image')} onApply={source => { const imageMode = modes.find(item => item.enabled && item.inputType === 'multi_image'); if (!imageMode) return; update({ projectId: incomingContext?.projectId || validContextId(search.get('project')) || projectId, canvasContext: incomingContext, modeId: imageMode.id, modelId: '', images: [source], audio: null, generateAudio: false, duration: 0, resolution: '', ratio: '' }); setEstimate(null); toast.success('参考图片已带入，请检查提示词并重新预估。') }} />
    <Dialog open={confirm} onOpenChange={setConfirm}><DialogContent><DialogHeader><DialogTitle>确认生成这个镜头？</DialogTitle><DialogDescription>预估 ¥ {estimate?.billing.estimatedTotal.toFixed(2)}。提交时按当时有效价格扣费，图片与音频将在此时上传。</DialogDescription></DialogHeader><p className="line-clamp-4 text-sm leading-7">{draft.prompt}</p>{local.conflict && <p role="alert" className="text-sm text-destructive">草稿已在其他页面更新，请返回编辑并读取最新草稿。</p>}<DialogFooter><Button variant="outline" onClick={() => setConfirm(false)}>继续编辑</Button><Button disabled={locked || !canEstimate || !estimate?.available || !draft.prompt.trim() || !!pending || !!pendingError} onClick={() => { void submit() }}>确认并生成</Button></DialogFooter></DialogContent></Dialog>
  </div>
}

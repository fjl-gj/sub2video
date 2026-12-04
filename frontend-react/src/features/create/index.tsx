import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'
import axios from 'axios'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useSidebar } from '@/components/ui/sidebar'
import { ArrowRight, AtSign, Loader2, Music2, Plus, RefreshCw, X, Type, Images, Image, Maximize2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage, isDefiniteRejection } from '@/lib/api'
import { createVideoTaskTitle } from '@/lib/task-title'
import { useAuth } from '@/lib/auth'
import { getAuthSession } from '@/lib/auth-session'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { PromptEditor, type PromptEditorHandle, type PromptMention } from '@/components/ui/prompt-editor'
import { audioMentionError, invalidateAudioMentions, invalidatePictureMentions, pictureMentionError, removeAudioMention, removePictureMention } from '@/lib/prompt-mentions'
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
import { H3PromptEditor } from './h3-prompt-editor'
import { AudioReferenceRepair } from './audio-reference-repair'
import { RoleBindingsEditor } from './role-bindings-editor'
import { useRoleReferences } from './use-role-references'
import { attachmentKey, resolveRoleBindings } from '@/lib/role-bindings'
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
    referenceRevision.current++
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
  const estimateReady = !!estimate?.available && Number.isFinite(estimate.billing.estimatedTotal) && estimate.billing.estimatedTotal >= 0
  const [pickerIndex, setPickerIndex] = useState<number | null>(null)
  const [addingReferences, setAddingReferences] = useState(false)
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
  const referenceBusy = useRef(false)
  const referenceRevision = useRef(0)
  const locked = submitting || !local.ready || local.conflict || !pendingReady
  const referenceContext = useRef({ draft, locked, modeId: mode?.id, modelId, catalog: catalog.data })
  useLayoutEffect(() => { referenceContext.current = { draft, locked, modeId: mode?.id, modelId, catalog: catalog.data } }, [draft, locked, mode?.id, modelId, catalog.data])
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key === `s2v.react-draft-revision.${auth.user?.id}`) referenceRevision.current++ }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [auth.user?.id])
  const imageCount = draft.images.filter(Boolean).length
  const audioCapacity = settings?.maxReferenceAudios || 0
  const roleReferences = useRoleReferences(draft.images, draft.audios, mode?.inputType === 'multi_image')
  const roleBinding = mode?.inputType === 'multi_image' && draft.roleBindings?.projectId === projectId ? draft.roleBindings : undefined
  const roleBindingError = roleBinding ? !roleReferences.ready ? '正在核对角色素材身份…'
    : roleReferences.error || resolveRoleBindings(roleBinding.roles, roleBinding.assignments, roleReferences.images, roleReferences.audios, generateAudio, audioCapacity).issues[0]
      || (roleBinding.appliedPrompt !== draft.prompt ? '提示词已变化，请打开“角色对应”重新预览并确认。' : '') : ''
  const audioNumbers = generateAudio ? draft.audios.flatMap((file, index) => file ? [index + 1] : []) : []
  const localReferenceBytes = [...draft.images, ...(generateAudio ? draft.audios : [])].reduce((total, file) => total + (file instanceof File ? file.size : 0), 0)
  const materialsReady = mode?.inputType === 'text' || (mode?.inputType === 'first_last'
    ? !!draft.images[0] && !!draft.images[1]
    : imageCount >= (settings?.minImages || 1) && imageCount <= (settings?.maxImages || 9))
  const promptMentions: PromptMention[] = [
    ...(mode?.inputType === 'text' ? [] : draft.images.flatMap((file, index) => file ? [{ id: `picture-${index + 1}`, label: `图片${index + 1} · ${file.name}`, text: `@图片${index + 1}` }] : [])),
    ...(generateAudio ? draft.audios.flatMap((file, index) => file ? [{ id: `audio-${index + 1}`, label: `音频${index + 1} · ${file.name}`, text: `<Audio ${index + 1}>` }] : []) : []),
  ]
  const audioReferenceError = audioMentionError(draft.prompt, audioNumbers, audioCapacity)
  const mentionError = pictureMentionError(draft.prompt, mode?.inputType === 'text' ? [] : draft.images.flatMap((file, index) => file ? [index + 1] : []))
    || (!generateAudio && draft.audios.some(Boolean) && audioReferenceError ? '自动生成音频已关闭，参考音频和提示词已保留。请重新开启，或修复音频引用后再生成。' : audioReferenceError)
    || (generateAudio && draft.audios.some(file => !file) ? '参考音频缺失，请重新选择。' : '')
    || (generateAudio && draft.audios.length > audioCapacity ? `当前模式最多支持 ${audioCapacity} 个参考音频，请移除多余音频。` : '')
    || (localReferenceBytes > 50 * 1024 * 1024 ? '参考图片和音频合计不能超过 50 MB，请减少素材或压缩文件。' : '')
  const canEstimate = !addingReferences && parametersReady && !!mode?.enabled && !!settings && !!duration && !!resolution && !!ratio && materialsReady && !mentionError && !roleBindingError
  const fingerprint = JSON.stringify([
    projectId, canvasContext, mode?.id, modelId, duration, resolution, ratio, generateAudio,
    draft.images.map(file => file instanceof File ? [file.name, file.size, file.lastModified] : file ? [file.type, file.id] : null),
    draft.audios.map(file => file instanceof File ? [file.name, file.size, file.lastModified] : file ? [file.type, file.id] : null),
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
    if (generateAudio && draft.audios.length) meta.audios = draft.audios.map((file, index) => ({ type: file instanceof File ? 'upload' : file!.type, id: file instanceof File ? 'local-preview-audio-' + index : file!.id }))
    return meta
  }
  function parameters(): Omit<TaskPayload, 'title' | 'prompt' | 'expectedTotal'> {
    return { ...(projectId ? { projectId } : {}), ...(canvasContext ? { canvasContext } : {}), modeId: mode!.id, modelId, durationSec: duration, resolution, aspectRatio: ratio, generateAudio, sourceMeta: sourceMeta() }
  }
  async function getEstimate() {
    if (!canEstimate || locked || referenceBusy.current) return
    const sequence = ++estimateSequence.current
    setEstimating(true); setEstimate(null); setEstimateError(''); setSubmitError('')
    try {
      const result = await api.post<Estimate>('/client/tasks/estimate', { ...parameters(), prompt: draft.prompt })
      if (active.current && sequence === estimateSequence.current) setEstimate(result)
    } catch (error) {
      if (active.current && sequence === estimateSequence.current) setEstimateError(errorMessage(error))
    } finally {
      if (active.current && sequence === estimateSequence.current) setEstimating(false)
    }
  }
  async function submit(recover = false) {
    if (!auth.user || submitting || !pendingReady || referenceBusy.current) return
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
        if (!estimateReady || !estimate || estimating || !canEstimate || !draft.prompt.trim()) throw new Error('请先准备素材、填写提示词并预估费用。')
        const references: Source[] = []
        if (mode?.inputType !== 'text') for (const file of draft.images.filter((item): item is NonNullable<DraftImage> => !!item)) {
          if (!(file instanceof File)) { references.push({ type: file.type, id: file.id }); continue }
          const savedKey = draft.roleUploads?.length ? await attachmentKey(file) : ''
          assertSession()
          const savedUpload = draft.roleUploads?.find(upload => !upload.audio && upload.key === savedKey)
          if (savedUpload) { references.push({ type: savedUpload.source.type, id: savedUpload.source.id }); continue }
          const form = new FormData(); form.append('file', file)
          const uploaded = await api.upload<{ id: string }>('/client/uploads', form)
          assertSession()
          if (typeof uploaded.id !== 'string' || !uploaded.id.trim()) throw new Error('图片上传未返回有效编号，请重新上传。')
          references.push({ type: 'upload', id: uploaded.id })
        }
        const meta = sourceMeta(references)
        if (generateAudio && draft.audios.length) {
          meta.audios = []
          for (const referenceAudio of draft.audios) {
            if (!referenceAudio) throw new Error('参考音频缺失，请重新选择。')
            if (referenceAudio instanceof File) {
              const savedKey = draft.roleUploads?.length ? await attachmentKey(referenceAudio) : ''
              assertSession()
              const savedUpload = draft.roleUploads?.find(upload => upload.audio && upload.key === savedKey)
              if (savedUpload) { meta.audios.push({ type: savedUpload.source.type, id: savedUpload.source.id }); continue }
              const form = new FormData(); form.append('file', referenceAudio)
              const uploaded = await api.upload<{ id: string }>('/client/uploads/reference-audio', form)
              assertSession()
              if (typeof uploaded.id !== 'string' || !uploaded.id.trim()) throw new Error('音频上传未返回有效编号，请重新上传。')
              meta.audios.push({ type: 'upload', id: uploaded.id })
            } else meta.audios.push({ type: referenceAudio.type, id: referenceAudio.id })
          }
        }
        request = { requestId: requestId(), payload: { ...parameters(), expectedTotal: estimate.billing.estimatedTotal, title: createVideoTaskTitle(draft.prompt, mode?.name || '视频创作', duration), prompt: draft.prompt.trim(), sourceMeta: meta } }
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
      if (request && axios.isAxiosError(error) && error.response?.status === 409 && error.response.data?.code === 'PRICE_CHANGED') {
        // This receipt guarantees no task was created. Never accept a replacement
        // price or reuse the rejected request without a fresh explicit confirmation.
        estimateSequence.current++
        setEstimate(null); setEstimateError(''); setEstimating(false); setConfirm(false)
        try {
          await clearPending(userId, request.requestId)
          assertSession()
          setPending(null); setPendingError('')
          setSubmitError('价格已变化，请重新预估费用并确认后再生成。')
        } catch (cause) { if (getAuthSession().id === sessionId) setSubmitError(errorMessage(cause)) }
        return
      }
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
  function chooseAudio(event: ChangeEvent<HTMLInputElement>, index?: number) {
    const files = Array.from(event.currentTarget.files || [])
    event.currentTarget.value = ''
    if (locked || !parametersReady || !generateAudio || !audioCapacity) return
    const valid = files.filter(file => {
      if (file.size > 0 && file.size <= 50 * 1024 * 1024 && /\.(mp3|wav|flac)$/i.test(file.name)) return true
      toast.error(`${file.name}：请选择 50 MB 以内的 MP3、WAV 或 FLAC 音频。`)
      return false
    })
    if (!valid.length) return
    const audios = [...draft.audios]
    if (index !== undefined) {
      if (index < 0 || index >= audios.length) return
      audios[index] = valid[0]
    } else audios.push(...valid.slice(0, Math.max(0, audioCapacity - audios.length)))
    update({ audios })
    if (index === undefined && valid.length > audioCapacity - draft.audios.length) toast.message(`当前模式最多 ${audioCapacity} 个参考音频，超出部分未加入。`)
  }
  function removeAudio(index: number) {
    if (locked) return
    update({ audios: draft.audios.filter((_, current) => current !== index), prompt: removeAudioMention(draft.prompt, index) })
  }
  function changePreferences(patch: Partial<typeof draft>) {
    update(patch)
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
      resolution: task.resolution || '', ratio: task.aspectRatio || '', generateAudio: !!task.generateAudio, images, roleBindings: undefined,
      audios: (task.sourceMeta?.audios || (task.sourceMeta?.audio ? [task.sourceMeta.audio] : [])).map((source, index) => asImage(source, index ? `原参考音频 ${index + 1}` : '原参考音频')) })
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
    update({ modeId: next.id, modelId: '', prompt: invalidateAudioMentions(invalidatePictureMentions(draft.prompt)), images: [], audios: [], generateAudio: false, duration: 0, resolution: '', ratio: '' })
    setEstimate(null)
  }
  async function addReferenceImages(files: File[]) {
    if (!files.length) return
    if (referenceBusy.current) {
      toast.message(`正在读取参考图片容量，本次未加入 ${files.length} 张，请稍后重新选择。`)
      return
    }
    const nextMode = mode?.inputType === 'text'
      ? modes.find(item => item.enabled && item.inputType === 'multi_image') || modes.find(item => item.enabled && item.inputType === 'first_last')
      : mode
    if (locked || !nextMode?.enabled || !['first_last', 'multi_image'].includes(nextMode.inputType)) {
      toast.error('当前图片创作能力暂不可用，请稍后再试。')
      return
    }
    const valid = files.filter(file => {
      if (['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && file.size > 0 && file.size <= 12 * 1024 * 1024) return true
      toast.error(`${file.name}：请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。`)
      return false
    })
    if (!valid.length) return
    const original = draft
    const selectedModeId = mode?.id
    const selectedModelId = modelId
    const sessionId = getAuthSession().id
    const revision = referenceRevision.current
    const sameMode = nextMode.id === selectedModeId
    const currentBatch = () => {
      const current = referenceContext.current
      return active.current && getAuthSession().id === sessionId && referenceRevision.current === revision && current.draft === original && !current.locked && current.modeId === selectedModeId && current.modelId === selectedModelId && current.catalog?.modes.some(item => item.id === nextMode.id && item.enabled)
    }
    referenceBusy.current = true
    setAddingReferences(true)
    try {
      const targetModelId = sameMode ? selectedModelId : undefined
      const capacity = sameMode && parametersReady && options.data ? options.data : await client.fetchQuery({
        queryKey: ['creation-options', nextMode.id, targetModelId],
        queryFn: () => api.get<Options>('/client/create/options', { modeId: nextMode.id, modelId: targetModelId }),
        staleTime: 0,
        retry: false,
      })
      if (!active.current || getAuthSession().id !== sessionId) return
      if (!currentBatch()) {
        toast.message(`创作状态已改变，本次选择的 ${files.length} 张图片未加入，请重新选择。`)
        return
      }
      if (!Number.isInteger(capacity.maxImages) || capacity.maxImages <= 0) {
        toast.error(`当前模式暂不支持参考图片，未加入 ${files.length} 张，请重新选择模式。`)
        return
      }
      const limit = nextMode.inputType === 'first_last' ? Math.min(2, capacity.maxImages) : capacity.maxImages
      const images = sameMode ? [...original.images] : []
      const accepted = valid.slice(0, Math.max(0, limit - images.filter(Boolean).length))
      for (const file of accepted) {
        const vacant = images.findIndex(image => !image)
        const index = vacant >= 0 ? vacant : images.length
        if (nextMode.inputType === 'first_last' && index > 1) break
        images[index] = file
      }
      if (accepted.length) {
        update(sameMode ? { images } : { modeId: nextMode.id, modelId: '', images, audios: [], generateAudio: false, duration: 0, resolution: '', ratio: '' })
        setEstimate(null)
      }
      if (files.length > 1 || accepted.length !== files.length) {
        const overLimit = valid.length - accepted.length
        toast.message(`已加入 ${accepted.length} 张，未加入 ${files.length - accepted.length} 张${overLimit ? `；当前模式最多 ${limit} 张参考图片` : ''}。`)
      }
    } catch (error) {
      if (active.current && getAuthSession().id === sessionId) {
        if (!currentBatch()) toast.message(`创作状态已改变，本次选择的 ${files.length} 张图片未加入，请重新选择。`)
        else toast.error(`${errorMessage(error, '参考图片容量读取失败')}；未加入 ${files.length} 张，请重新选择。`)
      }
    } finally {
      referenceBusy.current = false
      if (active.current) setAddingReferences(false)
    }
  }
  function addReferenceImage(file: File | undefined) {
    if (file) void addReferenceImages([file])
  }
  function openReferenceImages() {
    if (locked) return
    if (referenceBusy.current) { toast.message('正在读取参考图片容量，请稍候。'); return }
    quickImageInput.current?.click()
  }
  function applyTemplate(inputType: Exclude<InputType, 'unsupported'>, prompt: string) {
    if (locked || pending || pendingError) throw new Error('请先读取最新草稿或核对尚未完成的提交。')
    const nextMode = modes.find(item => item.inputType === inputType && item.enabled)
    if (!nextMode) {
      throw new Error('模板所需的创作模式当前不可用，请选择其他模板。')
    }
    const sameMode = nextMode.id === mode?.id
    update({ prompt, modeId: nextMode.id, ...(sameMode ? {} : { modelId: '', images: [], audios: [], generateAudio: false, duration: 0, resolution: '', ratio: '' }) })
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
    {(pending || pendingError) && <Alert><AlertTitle>有一笔提交需要核对</AlertTitle><AlertDescription><p>{pendingError || (pending && pending.payload.expectedTotal === undefined ? '旧提交缺少确认金额。先核对原请求，未创建时需重新预估确认。' : '上次请求可能已经创建任务。使用原请求核对，不会重复扣费。')}</p><div className="flex flex-wrap gap-2">{pending && <Button size="sm" onClick={() => { void submit(true) }} disabled={submitting}>核对原请求</Button>}<Button size="sm" variant="outline" asChild><Link to="/app/tasks">查看任务</Link></Button></div></AlertDescription></Alert>}

    <section className="creation-composer" aria-label="镜头编辑器" aria-busy={catalog.isPending || options.isFetching || !local.ready || addingReferences}>
      <fieldset disabled={locked} className="creation-editor-fields" onDragOverCapture={event => { if ((event.target as Element).closest?.('.prompt-textarea') && event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDropCapture={event => { if (!(event.target as Element).closest?.('.prompt-textarea') || !event.dataTransfer.types.includes('Files')) return; event.preventDefault(); event.stopPropagation(); void addReferenceImages(Array.from(event.dataTransfer.files)) }}>
        <PromptEditor ref={promptRef} id="prompt" label="画面描述" header={mode?.inputType === 'multi_image' ? <div className="prompt-editor-heading">
          <span className="text-sm font-medium" aria-hidden="true">画面描述</span>
          <div className="flex flex-wrap items-center justify-end gap-1">
            <RoleBindingsEditor
              key={projectId}
              projectId={projectId}
              projectName={projects.data?.items.find(project => project.id === projectId)?.name || '当前项目'}
              prompt={draft.prompt}
              images={draft.images}
              audios={draft.audios}
              imageReferences={roleReferences.images}
              audioReferences={roleReferences.audios}
              generateAudio={generateAudio}
              maxReferenceAudios={audioCapacity}
              maxImages={settings?.maxImages || 9}
              disabled={locked || addingReferences || !parametersReady || !roleReferences.ready || !!roleReferences.error}
              contextKey={JSON.stringify([fingerprint, referenceRevision.current])}
              value={roleBinding}
              uploads={draft.roleUploads}
              onUploadsSaved={roleUploads => { if (!locked) local.update({ roleUploads }) }}
              onApply={(roleBindings, prompt, materials) => {
                if (!locked && !addingReferences && parametersReady) update({ roleBindings, prompt, ...materials })
              }}
              onClear={() => { if (!locked) update({ roleBindings: undefined }) }}
              onUseSources={(images, audios) => {
                if (!locked && !addingReferences && parametersReady) update({ images, audios })
              }}
            />
            <H3PromptEditor
              value={draft.prompt}
              contextKey={JSON.stringify([fingerprint, referenceRevision.current])}
              disabled={locked || addingReferences || !parametersReady}
              images={draft.images.flatMap((image, index) => image ? [{ number: index + 1, name: image.name }] : [])}
              audios={generateAudio ? draft.audios.flatMap((audio, index) => audio ? [{ number: index + 1, name: audio.name }] : []) : []}
              generateAudio={generateAudio}
              maxReferenceAudios={audioCapacity}
              onApply={prompt => { if (!locked && !addingReferences && parametersReady) update({ prompt }) }}
            />
            <Button type="button" variant="ghost" size="icon-sm" aria-label="展开编辑画面描述" disabled={locked} onClick={() => promptRef.current?.open()}><Maximize2 /></Button>
          </div>
        </div> : undefined} value={draft.prompt} onChange={value => update({ prompt: value })} placeholder="描述画面、动作和镜头运动…" disabled={locked} maxLength={4000} mentions={promptMentions} onDropFile={addReferenceImage} onAddReference={openReferenceImages} />
        {generateAudio && <div className="creation-attached-audios">{draft.audios.map((audio, index) => audio && <div className="creation-attached-audio" key={index}><Music2 aria-hidden="true" /><span title={audio.name}>{`音频 ${index + 1} · <Audio ${index + 1}> · `}<span>{audio.name}</span></span><Button type="button" size="icon" variant="ghost" aria-label={`移除参考音频 ${index + 1}`} onClick={() => removeAudio(index)}><X /></Button></div>)}</div>}
        <div className="creation-composer-toolbar">
          <div className="creation-modes" role="tablist" aria-label="创作模式">{modes.map(item => {
              const Icon = item.inputType === 'text' ? Type : item.inputType === 'first_last' ? Image : Images
              return <button key={item.id} type="button" role="tab" title={item.name} aria-selected={mode?.id === item.id} disabled={!item.enabled || locked} onClick={() => changeMode(item)}><Icon aria-hidden="true" /><span>{item.inputType === 'first_last' ? '首尾帧' : item.inputType === 'multi_image' ? '多图参考' : '文生视频'}</span></button>
          })}</div>
          <div className="creation-tools">
            <Button type="button" size="icon" variant="ghost" aria-label="添加本地参考图片" title="添加参考图片" disabled={locked || addingReferences} aria-busy={addingReferences} onClick={openReferenceImages}><Plus /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label={audioNumbers.length ? '插入素材引用' : '插入图片引用'} title="插入素材引用" disabled={locked || addingReferences} onClick={() => promptRef.current?.insertMention()}><AtSign /></Button>
            {(mode?.inputType === 'first_last' || mode?.inputType === 'multi_image') && <CreationMaterials key={mode.inputType} inputType={mode.inputType} images={draft.images} maxImages={mode.inputType === 'first_last' ? 2 : settings?.maxImages || 1} disabled={locked} assetPickerOpen={pickerIndex !== null} onChange={changeMaterial} onAssetPick={pickAsset} />}
            <input ref={quickImageInput} type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label="添加本地参考图" className="sr-only" tabIndex={-1} disabled={locked || addingReferences} onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ''; void addReferenceImages(files) }} />
          </div>
          <CreationPreferences catalog={catalog.data} models={models} modelId={modelId} settings={settings} duration={duration} resolution={resolution} ratio={ratio} generateAudio={generateAudio} audios={draft.audios} disabled={locked || !settings} parametersReady={parametersReady} parametersPending={options.isFetching} update={changePreferences} onAudioChange={chooseAudio} onAudioRemove={removeAudio} />
        </div>
      </fieldset>
      {(catalog.isPending || options.isPending && mode && !settings || !local.ready) && <p role="status" className="sr-only">正在读取创作能力与草稿…</p>}
      {options.error && <div className="creation-inline-error"><PageError error={options.error} retry={() => { void options.refetch() }} /></div>}
      {mentionError && <p role="alert" className="creation-inline-error">{mentionError}</p>}
      {audioReferenceError && <AudioReferenceRepair
        value={draft.prompt}
        contextKey={JSON.stringify([fingerprint, referenceRevision.current])}
        audios={draft.audios.flatMap((audio, index) => audio ? [{ number: index + 1, name: audio.name }] : [])}
        capacity={audioCapacity}
        canGenerateAudio={!!settings?.supportsGeneratedAudio}
        hasRoleBindings={!!roleBinding}
        disabled={locked || addingReferences || !parametersReady}
        onApply={prompt => {
          if (locked || addingReferences || !parametersReady || !settings?.supportsGeneratedAudio) return
          update({ prompt, generateAudio: true, ...(roleBinding ? { roleBindings: {
            ...roleBinding,
            assignments: roleBinding.assignments.map(assignment => ({ ...assignment, audioKey: undefined })),
            appliedPrompt: '',
          } } : {}) })
          toast.success('音频引用已修复，自动生成音频已开启。')
        }}
      />}
      {roleBindingError && <p role="alert" className="creation-inline-error">{roleBindingError}</p>}
      {estimateError && <p role="alert" className="creation-inline-error">{estimateError}</p>}
      {submitError && <p role="alert" className="creation-inline-error">{submitError}</p>}
      <div className="creation-submit-bar">
        <div className="creation-price" data-estimated={!!estimate}>{estimate && <span>预计费用</span>}<strong>{estimate ? '¥ ' + estimate.billing.estimatedTotal.toFixed(2) : '等待预估'}</strong></div>
        <div className="creation-submit-actions"><Button variant="outline" size="lg" disabled={!canEstimate || estimating || locked} onClick={() => { void getEstimate() }}>{estimating ? <Loader2 className="animate-spin" /> : <RefreshCw />}预估费用</Button><Button size="lg" disabled={!canEstimate || !estimateReady || estimating || !draft.prompt.trim() || locked || !!pending || !!pendingError} onClick={() => setConfirm(true)}>{submitting && <Loader2 className="animate-spin" />}生成视频<ArrowRight /></Button></div>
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
    <RestoreImageReference assetId={fromTask ? '' : fromImage} blocked={locked || !!pending || !!pendingError || !catalog.data || !modes.some(item => item.enabled && item.inputType === 'multi_image')} onApply={source => { const imageMode = modes.find(item => item.enabled && item.inputType === 'multi_image'); if (!imageMode) return; update({ projectId: incomingContext?.projectId || validContextId(search.get('project')) || projectId, canvasContext: incomingContext, modeId: imageMode.id, modelId: '', images: [source], audios: [], generateAudio: false, duration: 0, resolution: '', ratio: '' }); setEstimate(null); toast.success('参考图片已带入，请检查提示词并重新预估。') }} />
    <Dialog open={confirm} onOpenChange={setConfirm}><DialogContent><DialogHeader><DialogTitle>确认生成这个镜头？</DialogTitle><DialogDescription>确认金额 ¥ {estimate?.billing.estimatedTotal.toFixed(2)}。价格变化需重新预估确认，图片与音频将在提交时上传。</DialogDescription></DialogHeader><p className="line-clamp-4 text-sm leading-7">{draft.prompt}</p>{local.conflict && <p role="alert" className="text-sm text-destructive">草稿已在其他页面更新，请返回编辑并读取最新草稿。</p>}<DialogFooter><Button variant="outline" onClick={() => setConfirm(false)}>继续编辑</Button><Button disabled={locked || !canEstimate || !estimateReady || estimating || !draft.prompt.trim() || !!pending || !!pendingError} onClick={() => { void submit() }}>确认并生成</Button></DialogFooter></DialogContent></Dialog>
  </div>
}

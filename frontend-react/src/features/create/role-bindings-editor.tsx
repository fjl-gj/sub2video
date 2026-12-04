import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import axios from 'axios'
import { Check, Copy, Loader2, Plus, Save, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { getAuthSession } from '@/lib/auth-session'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useAssetBlob } from '@/features/library/asset-media'
import { buildRoleBindingPreview, resolveRoleBindings, type RoleAssignment, type RoleBindingDraft, type RoleProfile, type RoleReference } from '@/lib/role-bindings'
import { requestId } from './pending'
import type { DraftImage, RoleUpload, Source, UploadedSource } from './types'
import './role-bindings-editor.css'

export type RoleBindingsEditorProps = {
  projectId: string
  projectName: string
  prompt: string
  images: DraftImage[]
  audios: DraftImage[]
  imageReferences: RoleReference[]
  audioReferences: RoleReference[]
  generateAudio: boolean
  maxReferenceAudios: number
  maxImages: number
  disabled: boolean
  contextKey: string
  value?: RoleBindingDraft
  uploads?: RoleUpload[]
  onUploadsSaved?: (uploads: RoleUpload[]) => void
  onApply: (value: RoleBindingDraft, prompt: string, materials?: { images: DraftImage[]; audios: DraftImage[] }) => void
  onClear: () => void
  onUseSources: (images: DraftImage[], audios: DraftImage[]) => void
}

type ProjectRoles = { projectId: string; revision: number; roles: RoleProfile[]; updatedAt: string }
type Preview = { prompt: string; issues: string[]; changes: string[] }
type EditorTab = 'roles' | 'speakers' | 'preview'
const keyOf = (source: Source) => `${source.type}:${source.id}`
const sourceImage = (source: Source, name: string): NonNullable<DraftImage> => source.type === 'asset'
  ? { type: 'asset', id: source.id, name, url: `/api/v1/client/assets/${encodeURIComponent(source.id)}` }
  : { type: 'upload', id: source.id, name, url: `/api/v1/client/uploads/${encodeURIComponent(source.id)}` }

function ReferenceMedia({ file, audio = false }: { file: DraftImage; audio?: boolean }) {
  const local = file instanceof File ? file : null
  const remote = useAssetBlob(file && !(file instanceof File) ? file.url : undefined)
  const [localMedia, setLocalMedia] = useState<{ file: File; url: string } | null>(null)
  useEffect(() => {
    if (!local) return
    const url = URL.createObjectURL(local)
    setLocalMedia({ file: local, url })
    return () => URL.revokeObjectURL(url)
  }, [local])
  const src = local ? localMedia?.file === local ? localMedia.url : '' : remote.url
  if (!src) return <span className='role-reference-loading'>{remote.error ? '素材暂不可预览' : <Loader2 className='size-4 animate-spin' aria-label='正在读取素材' />}</span>
  return audio ? <audio controls preload='metadata' src={src} aria-label={`试听 ${file?.name || '参考音频'}`} /> : <img src={src} alt={file?.name || '角色参考图'} />
}

export function RoleBindingsEditor(props: RoleBindingsEditorProps) {
  const { projectId, projectName, prompt, images, audios, imageReferences, audioReferences, generateAudio, maxReferenceAudios, maxImages, disabled, contextKey, value, uploads, onUploadsSaved, onApply, onClear, onUseSources } = props
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<EditorTab>('roles')
  const [roles, setRoles] = useState<RoleProfile[]>([])
  const [assignments, setAssignments] = useState<RoleAssignment[]>([])
  const [selectedRole, setSelectedRole] = useState('')
  const [revision, setRevision] = useState(0)
  const [sourceFingerprint, setSourceFingerprint] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saveUncertain, setSaveUncertain] = useState(false)
  const [saved, setSaved] = useState(false)
  const [revisionNotice, setRevisionNotice] = useState('')
  const [changedPictures, setChangedPictures] = useState<Set<string>>(new Set())
  const [changedAudios, setChangedAudios] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<Preview | null>(null)
  const [deleteRole, setDeleteRole] = useState<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const epoch = useRef(0)
  const mounted = useRef(true)
  const uploadCache = useRef(new Map<string, UploadedSource>())
  const uploadSession = useRef('')
  const reopenAssignments = useRef<{ projectId: string; assignments: RoleAssignment[] } | null>(null)
  const fingerprint = JSON.stringify([projectId, contextKey, prompt, imageReferences, audioReferences, generateAudio, maxReferenceAudios, maxImages])
  const current = useRef({ fingerprint, disabled, open })
  useLayoutEffect(() => { current.current = { fingerprint, disabled, open } }, [fingerprint, disabled, open])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const stale = open && sourceFingerprint !== fingerprint
  const blocked = disabled || stale || loading || saving || !!loadError || saveUncertain
  const activeRole = roles.find(role => role.id === selectedRole)
  const activeAssignment = assignments.find(item => item.roleId === selectedRole)
  const resolved = resolveRoleBindings(roles, assignments, imageReferences, audioReferences, generateAudio, maxReferenceAudios)
  const enabledRoles = roles.filter(role => assignments.some(item => item.roleId === role.id))

  function changed() { setPreview(null); setSaved(false); setSaveError('') }
  function editRole(id: string, patch: Partial<RoleProfile>) {
    if (blocked) return
    setRoles(items => items.map(item => item.id === id ? { ...item, ...patch, id } : item))
    changed()
  }
  function editAssignment(id: string, patch: Partial<RoleAssignment>) {
    if (blocked) return
    if ('imageKeys' in patch) setChangedPictures(items => new Set([...items, id]))
    if ('audioKey' in patch) setChangedAudios(items => new Set([...items, id]))
    setAssignments(items => items.map(item => item.roleId === id ? { ...item, ...patch, roleId: id } : item))
    changed()
  }
  function enableRole(role: RoleProfile, enabled: boolean) {
    if (blocked) return
    if (!enabled) setAssignments(items => items.filter(item => item.roleId !== role.id))
    else if (!assignments.some(item => item.roleId === role.id)) {
      let subjectNumber = 1
      while (assignments.some(item => item.subjectNumber === subjectNumber)) subjectNumber++
      setAssignments(items => [...items, { roleId: role.id, subjectNumber, imageKeys: role.imageSources.map(keyOf).filter(key => imageReferences.some(reference => reference.key === key)), ...(role.audioSource && audioReferences.some(reference => reference.key === keyOf(role.audioSource!)) ? { audioKey: keyOf(role.audioSource) } : {}), speakerOrder: null }])
    }
    changed()
  }
  async function readCurrent(forceProject = false) {
    const operation = ++epoch.current
    const source = fingerprint
    const session = getAuthSession().id
    if (uploadSession.current !== session) { uploadCache.current.clear(); uploadSession.current = session }
    for (const upload of uploads || []) uploadCache.current.set(`${upload.audio ? 'audio' : 'image'}:${upload.key}`, upload.source)
    setLoading(true); setLoadError(''); setSaveError(''); setSaveUncertain(false); setSaved(false); setPreview(null)
    setSourceFingerprint(source)
    try {
      const result = await api.get<ProjectRoles>(`/client/projects/${encodeURIComponent(projectId)}/roles`)
      if (!mounted.current || operation !== epoch.current || getAuthSession().id !== session) return
      if (current.current.fingerprint !== source) { setLoadError('草稿或素材已变化，请重新读取。'); return }
      if (result.projectId !== projectId || !Number.isSafeInteger(result.revision) || !Array.isArray(result.roles)) throw new Error('角色资料返回不完整，请重新读取。')
      const local = value?.projectId === projectId ? value : undefined
      const sameRevision = local?.projectRevision === result.revision
      const keepDraft = local && !forceProject && sameRevision
      const merged = keepDraft ? [...local.roles, ...result.roles.filter(role => !local.roles.some(item => item.id === role.id))] : result.roles
      setRevisionNotice(local && !sameRevision ? '项目角色已有更新，已读取最新项目资料。当前提示词保持原样，重新预览确认后才会应用。' : '')
      setRoles(merged.map(role => ({ ...role, imageSources: role.imageSources || [] })))
      setChangedPictures(new Set()); setChangedAudios(new Set())
      const returning = reopenAssignments.current?.projectId === projectId ? reopenAssignments.current : null
      setAssignments(returning ? returning.assignments.map(item => {
        const role = merged.find(profile => profile.id === item.roleId)
        const savedImages = role?.imageSources.map(keyOf).filter(key => imageReferences.some(reference => reference.key === key)) || []
        return { ...item, imageKeys: savedImages.length ? savedImages : item.imageKeys.filter(key => imageReferences.some(reference => reference.key === key)), audioKey: role?.audioSource && audioReferences.some(reference => reference.key === keyOf(role.audioSource!)) ? keyOf(role.audioSource) : item.audioKey }
      }) : local?.assignments.map(item => ({ ...item, imageKeys: [...item.imageKeys] })) || [])
      reopenAssignments.current = null
      setRevision(result.revision)
      setSelectedRole(merged[0]?.id || '')
      setTab('roles')
    } catch (cause) {
      if (mounted.current && operation === epoch.current && getAuthSession().id === session) setLoadError(errorMessage(cause, '项目角色暂时无法读取。'))
    } finally { if (mounted.current && operation === epoch.current) setLoading(false) }
  }
  function changeOpen(next: boolean) {
    if (saving) return
    setOpen(next)
    if (next) void readCurrent()
    else { epoch.current++; setLoading(false); setDeleteRole(null) }
  }
  function addRole() {
    if (blocked || roles.length >= 30) return
    const role: RoleProfile = { id: `role_${requestId()}`, name: '', description: '', voiceDescription: '', imageSources: [] }
    setRoles(items => [...items, role]); setSelectedRole(role.id); enableRole(role, true)
  }
  async function saveProject() {
    if (blocked) return
    if (roles.some(role => !role.name.trim() || role.name.trim().length > 64)) { setSaveError('每个角色都需要填写64字以内的姓名。'); return }
    const source = fingerprint
    const session = getAuthSession().id
    let writeSent = false
    const assertContext = () => {
      if (!mounted.current || getAuthSession().id !== session || current.current.disabled || current.current.fingerprint !== source || !current.current.open) throw new Error('账号、草稿或素材已变化。已上传文件不会重复上传；请重新读取后继续。')
    }
    setSaving(true); setSaveError(''); setSaved(false); setPreview(null)
    try {
      const resolveSource = async (reference: RoleReference, audio: boolean): Promise<Source> => {
        const file = (audio ? audios : images)[reference.number - 1]
        if (!file) throw new Error(`${reference.name} 已移除，请重新选择。`)
        if (!(file instanceof File)) return { type: file.type, id: file.id }
        const cacheKey = `${audio ? 'audio' : 'image'}:${reference.key}`
        const existing = uploadCache.current.get(cacheKey)
        if (existing) return { type: existing.type, id: existing.id }
        assertContext()
        const form = new FormData(); form.append('file', file)
        const uploaded = await api.upload<{ id: string; fileName?: string }>(audio ? '/client/uploads/reference-audio' : '/client/uploads', form)
        if (typeof uploaded.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uploaded.id)) throw new Error('上传没有返回有效素材编号，请重新读取并核对。')
        const item: UploadedSource = { type: 'upload', id: uploaded.id, name: uploaded.fileName || file.name, url: `/api/v1/client/uploads/${encodeURIComponent(uploaded.id)}` }
        uploadCache.current.set(cacheKey, item)
        assertContext()
        onUploadsSaved?.(Array.from(uploadCache.current, ([cacheIdentity, savedSource]) => ({ key: cacheIdentity.slice(cacheIdentity.indexOf(':') + 1), audio: cacheIdentity.startsWith('audio:'), source: savedSource })))
        return { type: item.type, id: item.id }
      }
      const next: RoleProfile[] = []
      for (const role of roles) {
        const assignment = assignments.find(item => item.roleId === role.id)
        if (!assignment) { next.push({ ...role, name: role.name.trim() }); continue }
        const imageSources: Source[] = changedPictures.has(role.id) ? [] : [...role.imageSources]
        for (const key of changedPictures.has(role.id) ? assignment.imageKeys : []) {
          const matches = imageReferences.filter(reference => reference.key === key)
          if (matches.length !== 1) throw new Error(`${role.name} 的参考图已变化或重复，请重新选择。`)
          imageSources.push(await resolveSource(matches[0], false))
        }
        let audioSource: Source | undefined = changedAudios.has(role.id) ? undefined : role.audioSource
        if (changedAudios.has(role.id) && assignment.audioKey) {
          const matches = audioReferences.filter(reference => reference.key === assignment.audioKey)
          if (matches.length !== 1) throw new Error(`${role.name} 的参考音频已变化或重复，请重新选择。`)
          audioSource = await resolveSource(matches[0], true)
          if (audioSource.type !== 'upload') throw new Error('参考音频请使用本地上传文件。')
        }
        next.push({ ...role, name: role.name.trim(), imageSources, audioSource })
      }
      assertContext(); writeSent = true
      const result = await api.put<ProjectRoles>(`/client/projects/${encodeURIComponent(projectId)}/roles`, { expectedRevision: revision, roles: next })
      assertContext()
      if (result.projectId !== projectId || result.revision <= revision || !Array.isArray(result.roles)) throw new Error('保存回执未确认，请重新读取项目资料。')
      setRoles(result.roles); setRevision(result.revision); setSaved(true)
      toast.success('项目角色资料已保存')
    } catch (cause) {
      if (!mounted.current || getAuthSession().id !== session) return
      const uncertain = writeSent || axios.isAxiosError(cause) && (!cause.response || cause.response.status >= 500)
      setSaveUncertain(uncertain)
      setSaveError(`${errorMessage(cause)}${uncertain ? ' 请重新读取项目角色，核对后继续；不会自动重试保存。' : ''}`)
    } finally { if (mounted.current) setSaving(false) }
  }
  function makePreview() {
    if (blocked) return
    const result = buildRoleBindingPreview(prompt, resolved.bindings)
    setPreview({ ...result, issues: [...resolved.issues, ...result.issues, ...(result.prompt.length > 4000 ? ['角色对应后的完整提示词超过4000字符，请先缩短描述。'] : [])] })
    setTab('preview')
  }
  function apply() {
    if (blocked || !preview || preview.issues.length || !assignments.length) return
    const replacements = (references: RoleReference[], files: DraftImage[], audio: boolean) => files.map((file, index) => {
      const reference = references.find(item => item.number === index + 1)
      return reference && file instanceof File ? uploadCache.current.get(`${audio ? 'audio' : 'image'}:${reference.key}`) || file : file
    })
    const nextImages = replacements(imageReferences, images, false)
    const nextAudios = replacements(audioReferences, audios, true)
    const nextKey = (key: string, audio: boolean) => {
      const source = uploadCache.current.get(`${audio ? 'audio' : 'image'}:${key}`)
      return source ? keyOf(source) : key
    }
    const nextAssignments = assignments.map(item => ({ ...item, imageKeys: item.imageKeys.map(key => nextKey(key, false)), audioKey: item.audioKey ? nextKey(item.audioKey, true) : undefined }))
    onApply({ projectId, projectRevision: revision, roles, assignments: nextAssignments, appliedPrompt: preview.prompt }, preview.prompt, { images: nextImages, audios: nextAudios })
    setOpen(false)
    toast.success('角色与声音对应已应用到本次提示词')
  }
  function useSavedSources() {
    if (blocked || !enabledRoles.length) return
    try {
      const nextImages = [...images]
      const nextAudios = [...audios]
      const seenImages = new Set(imageReferences.map(item => item.key))
      const seenAudios = new Set(audioReferences.map(item => item.key))
      for (const reference of imageReferences) {
        const savedSource = uploadCache.current.get(`image:${reference.key}`)
        if (savedSource) seenImages.add(keyOf(savedSource))
      }
      for (const reference of audioReferences) {
        const savedSource = uploadCache.current.get(`audio:${reference.key}`)
        if (savedSource) seenAudios.add(keyOf(savedSource))
      }
      for (const role of enabledRoles) {
        for (const [index, source] of role.imageSources.entries()) {
          if (seenImages.has(keyOf(source))) continue
          if (nextImages.filter(Boolean).length >= maxImages) throw new Error(`当前模式最多${maxImages}张参考图，请先移除多余素材。`)
          nextImages.push(sourceImage(source, `${role.name} · 已存参考图${index + 1}`)); seenImages.add(keyOf(source))
        }
        if (role.audioSource && !seenAudios.has(keyOf(role.audioSource))) {
          if (role.audioSource.type !== 'upload') throw new Error('已存参考音频格式不兼容，请重新上传音频并保存角色。')
          if (!generateAudio) throw new Error('请先在创作偏好开启自动生成音频，再载入已存参考音频。')
          if (nextAudios.filter(Boolean).length >= maxReferenceAudios) throw new Error(`当前模式最多${maxReferenceAudios}份参考音频，请先移除多余素材。`)
          nextAudios.push(sourceImage(role.audioSource, `${role.name} · 已存参考音频`)); seenAudios.add(keyOf(role.audioSource))
        }
      }
      reopenAssignments.current = { projectId, assignments: assignments.map(item => ({ ...item, imageKeys: [...item.imageKeys] })) }
      onUseSources(nextImages, nextAudios); setOpen(false)
      toast.success('已存素材已带入，请重新打开角色对应并确认本次编号')
    } catch (cause) { setSaveError(errorMessage(cause)) }
  }
  async function copyLabel(assignment: RoleAssignment) {
    const label = `<Subject ${assignment.subjectNumber}>${assignment.speakerOrder === null ? '' : ` (S${assignment.speakerOrder})`}`
    try { await navigator.clipboard.writeText(label); toast.success('角色标签已复制，请放到对应发声位置') }
    catch { toast.error(`请手动复制：${label}`) }
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild><Button ref={trigger} type='button' variant='ghost' size='sm' disabled={disabled || !projectId} aria-label='设置角色与声音对应' title='角色对应'><Users /><span className='role-bindings-trigger-label'>角色对应</span></Button></DialogTrigger>
    <DialogContent className='role-bindings-dialog' onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll: true }) }} onEscapeKeyDown={event => { if (saving) event.preventDefault() }}>
      <DialogHeader><DialogTitle>角色与声音对应</DialogTitle><DialogDescription>{projectName} · 项目角色可长期复用，Picture、Audio 和 S 编号只用于本次视频。</DialogDescription></DialogHeader>
      {stale && <Alert variant='destructive'><AlertTitle>当前草稿或素材已变化</AlertTitle><AlertDescription>请重新读取后再预览，避免旧对应覆盖新内容。</AlertDescription></Alert>}
      {(stale || loadError || saveUncertain) && <div className='role-bindings-actions'><Button type='button' variant='outline' disabled={saving || disabled} onClick={() => { void readCurrent(saveUncertain) }}>重新读取当前资料</Button></div>}
      <Tabs value={tab} onValueChange={next => setTab(next as EditorTab)} className='role-bindings-tabs'>
        <TabsList className='role-bindings-tab-list'><TabsTrigger value='roles'>角色与素材</TabsTrigger><TabsTrigger value='speakers'>开口顺序</TabsTrigger><TabsTrigger value='preview'>提示词预览</TabsTrigger></TabsList>
        <div className='role-bindings-body scroll-surface'>
          {loading && <p role='status' className='role-bindings-status'><Loader2 className='size-4 animate-spin' />正在读取项目角色…</p>}
          {loadError && <Alert variant='destructive'><AlertTitle>角色资料未读取</AlertTitle><AlertDescription>{loadError}</AlertDescription></Alert>}
          {saveError && <Alert variant='destructive'><AlertTitle>请核对角色资料</AlertTitle><AlertDescription>{saveError}</AlertDescription></Alert>}
          {saved && <p role='status' className='role-bindings-status'><Check className='size-4' />项目角色已保存。取消或关闭本窗口不会撤销这次明确保存。</p>}
          {revisionNotice && <p role='status'>{revisionNotice}</p>}
          <TabsContent value='roles' className='role-bindings-panel'>
            <div className='role-bindings-actions'><Button type='button' variant='outline' disabled={blocked || roles.length >= 30} onClick={addRole}><Plus />新增角色</Button><Button type='button' variant='outline' disabled={blocked || !enabledRoles.length} onClick={useSavedSources}>使用已存角色素材</Button></div>
            {!roles.length && !loading && !loadError && <p>先新增角色，再选择本次参考图和声音。人物姓名不会自动判断图片内容。</p>}
            {roles.length > 0 && <div className='role-bindings-workspace'>
              <nav className='role-bindings-list' aria-label='项目角色列表'>{roles.map(role => <Button key={role.id} type='button' variant={selectedRole === role.id ? 'secondary' : 'ghost'} aria-pressed={selectedRole === role.id} onClick={() => setSelectedRole(role.id)}><span>{role.name || '未命名角色'}</span>{assignments.some(item => item.roleId === role.id) && <span>本次使用</span>}</Button>)}</nav>
              {activeRole && <section className='role-bindings-detail' aria-label='编辑角色资料'>
                <div className='role-bindings-detail-heading'><Label className='role-bindings-check'><Checkbox checked={!!activeAssignment} disabled={blocked} onCheckedChange={next => enableRole(activeRole, next === true)} />本次使用此角色</Label><Button type='button' variant='ghost' size='icon-sm' aria-label={`移除角色 ${activeRole.name || '未命名角色'}`} disabled={blocked} onClick={() => setDeleteRole(activeRole.id)}><Trash2 /></Button></div>
                <div className='role-bindings-field'><Label htmlFor='role-name'>角色姓名</Label><Input id='role-name' value={activeRole.name} maxLength={64} disabled={blocked} onChange={event => editRole(activeRole.id, { name: event.currentTarget.value })} placeholder='例如：林峰' /></div>
                <div className='role-bindings-field'><Label htmlFor='role-description'>人物外观与固定特征</Label><Textarea id='role-description' value={activeRole.description} maxLength={1000} rows={3} disabled={blocked} onChange={event => editRole(activeRole.id, { description: event.currentTarget.value })} placeholder='年龄、外貌、服装和需要保留的特征' /></div>
                <div className='role-bindings-field'><Label htmlFor='role-voice'>声线描述</Label><Textarea id='role-voice' value={activeRole.voiceDescription} maxLength={500} rows={2} disabled={blocked} onChange={event => editRole(activeRole.id, { voiceDescription: event.currentTarget.value })} placeholder='例如：沉稳清晰的青年男声，语速自然' /><p>不上传参考音频时，由模型按声线描述生成对白。</p></div>
                {activeAssignment ? <>
                  <div className='role-bindings-field'><Label htmlFor='role-subject'>本次 Subject 编号</Label><Input id='role-subject' type='number' min={1} max={999} value={activeAssignment.subjectNumber || ''} disabled={blocked} onChange={event => editAssignment(activeRole.id, { subjectNumber: Number(event.currentTarget.value) })} /><p>对应提示词中的人物编号。场景等未选编号保持原样。</p></div>
                  <fieldset disabled={blocked} className='role-bindings-field'><legend>本次参考图（可多选）</legend><div className='role-bindings-images'>{imageReferences.map(reference => <Label key={`${reference.key}:${reference.number}`} className='role-bindings-image-choice'><Checkbox checked={activeAssignment.imageKeys.includes(reference.key)} onCheckedChange={checked => editAssignment(activeRole.id, { imageKeys: checked ? [...new Set([...activeAssignment.imageKeys, reference.key])] : activeAssignment.imageKeys.filter(key => key !== reference.key) })} /><span className='role-bindings-thumb'><ReferenceMedia file={images[reference.number - 1]} /></span><span>{`<Picture ${reference.number}> · ${reference.name}`}</span></Label>)}</div>{!imageReferences.length && <p>先在创作页添加参考图；本窗口不会自动挑选图片。</p>}{activeAssignment.imageKeys.some(key => !imageReferences.some(reference => reference.key === key)) && <p role='alert'>原参考图已移除或替换，请重新选择，不能沿用旧编号。</p>}</fieldset>
                  <div className='role-bindings-field'><Label htmlFor='role-audio'>本次声音来源</Label><Select value={activeAssignment.audioKey || 'generated'} disabled={blocked} onValueChange={next => editAssignment(activeRole.id, { audioKey: next === 'generated' ? undefined : next })}><SelectTrigger id='role-audio'><SelectValue /></SelectTrigger><SelectContent><SelectItem value='generated'>按声线描述生成（不传参考音频）</SelectItem>{audioReferences.map(reference => <SelectItem key={`${reference.key}:${reference.number}`} value={reference.key}>{`<Audio ${reference.number}> · ${reference.name}`}</SelectItem>)}</SelectContent></Select>{activeAssignment.audioKey && !audioReferences.some(reference => reference.key === activeAssignment.audioKey) && <p role='alert'>原参考音频已移除或替换，请重新选择。</p>}{activeAssignment.audioKey && audioReferences.find(reference => reference.key === activeAssignment.audioKey) && <ReferenceMedia audio file={audios[audioReferences.find(reference => reference.key === activeAssignment.audioKey)!.number - 1]} />}<p>{generateAudio ? '已开启自动生成音频。参考音频只用于引导指定音色，不决定说话人编号。' : '如需角色说话，请先在创作偏好开启自动生成音频。'}</p></div>
                </> : <p>此角色资料仍可保存；勾选“本次使用此角色”后设置本次图片和声音对应。</p>}
              </section>}
            </div>}
            <div className='role-bindings-save'><p>保存项目角色会上传所选本地参考文件，并保留角色资料；不会生成视频。只预览或取消不会上传。</p><Button type='button' variant='outline' disabled={blocked || !roles.length && revision === 0} onClick={() => { void saveProject() }}>{saving ? <Loader2 className='size-4 animate-spin' /> : <Save />}保存项目角色</Button></div>
          </TabsContent>
          <TabsContent value='speakers' className='role-bindings-panel'>
            <p>按整条目标视频首次开口的顺序设置 S1、S2、S3。同一个角色在后续镜头继续使用同一编号；不说话的角色选择“不说话”。</p>
            {!enabledRoles.length && <p>先在“角色与素材”中勾选本次使用的角色。</p>}
            {enabledRoles.map(role => {
              const assignment = assignments.find(item => item.roleId === role.id)!
              return <section key={role.id} className='role-bindings-speaker'><div><strong>{role.name || '未命名角色'}</strong><code>{`<Subject ${assignment.subjectNumber}>`}</code></div><div className='role-bindings-field'><Label htmlFor={`role-order-${role.id}`}>{role.name || '未命名角色'}的首次开口顺序</Label><Select value={assignment.speakerOrder === null ? 'silent' : String(assignment.speakerOrder)} disabled={blocked} onValueChange={next => editAssignment(role.id, { speakerOrder: next === 'silent' ? null : Number(next) })}><SelectTrigger id={`role-order-${role.id}`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value='silent'>本次不说话</SelectItem>{enabledRoles.map((_, index) => <SelectItem key={index + 1} value={String(index + 1)}>{`第${index + 1}个开口 · S${index + 1}`}</SelectItem>)}</SelectContent></Select></div><div className='role-bindings-label'><code>{`<Subject ${assignment.subjectNumber}>${assignment.speakerOrder === null ? '' : ` (S${assignment.speakerOrder})`}`}</code><Button type='button' variant='ghost' size='sm' onClick={() => { void copyLabel(assignment) }}><Copy />复制角色标签</Button></div><p>在分镜中，把角色标签放到该角色对白之前；系统不根据人名猜测谁在说话。</p></section>
            })}
          </TabsContent>
          <TabsContent value='preview' className='role-bindings-panel'>
            <p>仅修改明确选择的角色定义、声音引用和已标注的说话人标签。对白、剧情与其他人物／场景保留。</p>
            {!preview && <p>设置完成后点击“预览对应提示词”，检查完整改动，再应用到本次草稿。</p>}
            {preview && <>{preview.issues.length > 0 ? <Alert variant='destructive'><AlertTitle>对应关系需要完善</AlertTitle><AlertDescription><ul>{preview.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></AlertDescription></Alert> : <Alert><AlertTitle>对应检查通过</AlertTitle><AlertDescription>应用后才会写回创作页，仍需预估费用并确认生成。</AlertDescription></Alert>}{preview.changes.length > 0 && <ul className='role-bindings-changes'>{preview.changes.map((change, index) => <li key={index}>{change}</li>)}</ul>}<Label htmlFor='role-prompt-preview'>角色对应后的完整提示词</Label><Textarea id='role-prompt-preview' value={preview.prompt} readOnly rows={16} /></>}
          </TabsContent>
        </div>
      </Tabs>
      <DialogFooter className='role-bindings-footer'>{value?.projectId === projectId && <Button type='button' variant='ghost' disabled={saving || disabled || stale} onClick={() => { onClear(); setOpen(false) }}>解除本次角色对应</Button>}<Button type='button' variant='outline' disabled={saving} onClick={() => changeOpen(false)}>取消</Button><Button type='button' variant='outline' disabled={blocked || !assignments.length} onClick={makePreview}>预览对应提示词</Button><Button type='button' disabled={blocked || !preview || !!preview.issues.length || !assignments.length} onClick={apply}>应用角色对应</Button></DialogFooter>
      <AlertDialog open={!!deleteRole} onOpenChange={next => { if (!next) setDeleteRole(null) }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>移除这个角色？</AlertDialogTitle><AlertDialogDescription>将从本窗口移除角色资料和本次对应。图片、音频和现有提示词不会删除；项目资料需明确保存后才更新。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>保留角色</AlertDialogCancel><AlertDialogAction onClick={() => { const id = deleteRole; setRoles(items => items.filter(item => item.id !== id)); setAssignments(items => items.filter(item => item.roleId !== id)); setSelectedRole(roles.find(item => item.id !== id)?.id || ''); setDeleteRole(null); changed() }}>确认移除角色</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </DialogContent>
  </Dialog>
}

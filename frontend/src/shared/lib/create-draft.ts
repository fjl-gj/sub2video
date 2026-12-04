export type ImageVariant = 'keyframes' | 'multi'
export type WorkflowInputType = 'text' | 'first_last' | 'multi_image'

export const MAX_REF_IMAGES = 9
export const MAX_KEYFRAME_EXTRAS = 6

export interface CreateFrameSlot {
  uploaded: boolean
  assetId: string
  picking: boolean
  previewUrl?: string
  fileName?: string
  file?: File
  localFileId?: string
  uploadId?: string
}

export interface CreateDraft {
  version: 4
  workflowInputType: WorkflowInputType
  prompt: string
  ratio: string
  durationSec: string
  resolution: string
  carrierId?: string
  modelId?: string
  audioMode?: 'none' | 'generate' | 'reference'
  referenceAudioId?: string
  referenceAudioName?: string
  referenceAudioLocalId?: string
  firstFrame: CreateFrameSlot
  lastFrame: CreateFrameSlot
  extraFrames: CreateFrameSlot[]
  multiFrames: CreateFrameSlot[]
}

// The unowned legacy key is deliberately not imported: its author cannot be
// established when several people have used the same browser.
export const createDraftStorageKey = (userId: string, scope = '') => scope
  ? `sub2video.director-draft.${encodeURIComponent(userId)}.${encodeURIComponent(scope)}`
  : `sub2video.create-draft.${encodeURIComponent(userId)}`

export function emptySlot(): CreateFrameSlot {
  return { uploaded: false, assetId: '', picking: false }
}

export function emptyCreateDraft(): CreateDraft {
  return {
    version: 4,
    workflowInputType: 'first_last',
    prompt: '',
    ratio: '9:16',
    durationSec: '15',
    resolution: '768P',
    firstFrame: emptySlot(),
    lastFrame: emptySlot(),
    extraFrames: [],
    multiFrames: [emptySlot()],
  }
}

function sanitizeSlot(slot: CreateFrameSlot): CreateFrameSlot {
  const previewUrl = typeof slot.previewUrl === 'string' && !slot.previewUrl.startsWith('blob:')
    ? slot.previewUrl
    : undefined
  return {
    uploaded: Boolean(slot.assetId || slot.uploadId),
    assetId: slot.assetId,
    picking: false,
    previewUrl,
    fileName: typeof slot.fileName === 'string' ? slot.fileName : undefined,
    uploadId: typeof slot.uploadId === 'string' ? slot.uploadId : undefined,
    localFileId: !slot.assetId && !slot.uploadId && typeof slot.localFileId === 'string' ? slot.localFileId : undefined,
  }
}

function isWorkflowInputType(value: unknown): value is WorkflowInputType {
  return value === 'text' || value === 'first_last' || value === 'multi_image'
}

function parseResolution(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value
  return '768P'
}

function parseSlot(value: unknown): CreateFrameSlot {
  if (!value || typeof value !== 'object') return emptySlot()
  const slot = value as Partial<CreateFrameSlot>
  return {
    uploaded: Boolean(slot.assetId || slot.uploadId),
    assetId: typeof slot.assetId === 'string' ? slot.assetId : '',
    picking: false,
    previewUrl: typeof slot.previewUrl === 'string' && !slot.previewUrl.startsWith('blob:')
      ? slot.previewUrl
      : undefined,
    fileName: typeof slot.fileName === 'string' ? slot.fileName : undefined,
    uploadId: typeof slot.uploadId === 'string' ? slot.uploadId : undefined,
    localFileId: !slot.assetId && !slot.uploadId && typeof slot.localFileId === 'string' ? slot.localFileId : undefined,
  }
}

function parseSlots(value: unknown, max: number, fallback: CreateFrameSlot[] = []): CreateFrameSlot[] {
  if (!Array.isArray(value)) return fallback.map((slot) => sanitizeSlot(slot))
  return value.slice(0, max).map(parseSlot)
}

type LegacyCreateDraft = Partial<Omit<CreateDraft, 'version'>> & {
  version?: 1 | 2 | 3 | 4
  mode?: 'image' | 'text' | 'video'
  imageVariant?: ImageVariant
  referenceVideoUploaded?: boolean
}

function normalizeWorkflowInputType(parsed: LegacyCreateDraft): WorkflowInputType | null {
  if (isWorkflowInputType(parsed.workflowInputType)) return parsed.workflowInputType
  if (parsed.mode === 'text') return 'text'
  if (parsed.mode === 'image' || parsed.mode === 'video') {
    return parsed.imageVariant === 'multi' ? 'multi_image' : 'first_last'
  }
  return null
}

function migrateDraft(parsed: LegacyCreateDraft): CreateDraft | null {
  const workflowInputType = normalizeWorkflowInputType(parsed)
  if (!workflowInputType) return null

  const legacyMulti = Array.isArray(parsed.multiFrames) ? parsed.multiFrames : []

  return {
    version: 4,
    workflowInputType,
    prompt: typeof parsed.prompt === 'string' ? parsed.prompt : '',
    ratio: typeof parsed.ratio === 'string' ? parsed.ratio : '9:16',
    durationSec: typeof parsed.durationSec === 'string' ? parsed.durationSec : '15',
    resolution: parseResolution(parsed.resolution),
    carrierId: typeof parsed.carrierId === 'string' ? parsed.carrierId : undefined,
    modelId: typeof parsed.modelId === 'string' ? parsed.modelId : undefined,
    audioMode: parsed.audioMode === 'generate' || parsed.audioMode === 'reference' ? parsed.audioMode : 'none',
    referenceAudioId: typeof parsed.referenceAudioId === 'string' ? parsed.referenceAudioId : undefined,
    referenceAudioName: typeof parsed.referenceAudioName === 'string' ? parsed.referenceAudioName : undefined,
    referenceAudioLocalId: typeof parsed.referenceAudioLocalId === 'string' ? parsed.referenceAudioLocalId : undefined,
    firstFrame: parseSlot(parsed.firstFrame),
    lastFrame: parseSlot(parsed.lastFrame),
    extraFrames: parseSlots(parsed.extraFrames, MAX_REF_IMAGES),
    multiFrames: parsed.version === 2 || parsed.version === 3
      ? parseSlots(parsed.multiFrames, MAX_REF_IMAGES, [emptySlot()])
      : parseSlots(legacyMulti, MAX_REF_IMAGES, [emptySlot()]),
  }
}

export function loadCreateDraft(userId: string, scope = ''): CreateDraft | null {
  if (!userId || typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(createDraftStorageKey(userId, scope))
    if (!raw) return null
    const parsed = JSON.parse(raw) as LegacyCreateDraft
    if (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3 && parsed.version !== 4) return null
    const draft = migrateDraft(parsed)
    if (!draft) return null
    if (draft.workflowInputType === 'multi_image' && !draft.multiFrames.length) draft.multiFrames = [emptySlot()]
    return draft
  }
  catch {
    return null
  }
}

export class CreateDraftConflictError extends Error {
  constructor() { super('草稿已在其他标签页更新。当前输入仍保留，请读取最新草稿后再继续。') }
}

export function serializeCreateDraft(draft: Omit<CreateDraft, 'version'>) {
  const payload: CreateDraft = {
    version: 4,
    workflowInputType: draft.workflowInputType,
    prompt: draft.prompt,
    ratio: draft.ratio,
    durationSec: draft.durationSec,
    resolution: draft.resolution,
    carrierId: draft.carrierId,
    modelId: draft.modelId,
    audioMode: draft.audioMode,
    referenceAudioId: draft.referenceAudioId,
    referenceAudioName: draft.referenceAudioName,
    referenceAudioLocalId: draft.referenceAudioLocalId,
    firstFrame: sanitizeSlot(draft.firstFrame),
    lastFrame: sanitizeSlot(draft.lastFrame),
    extraFrames: draft.extraFrames.map(sanitizeSlot),
    multiFrames: draft.multiFrames.map(sanitizeSlot),
  }
  return JSON.stringify(payload)
}

export function saveCreateDraft(userId: string, draft: Omit<CreateDraft, 'version'>, scope = '') {
  if (!userId || typeof window === 'undefined') return
  window.localStorage.setItem(createDraftStorageKey(userId, scope), serializeCreateDraft(draft))
}

export function clearCreateDraft(userId: string, scope = '') {
  if (!userId || typeof window === 'undefined') return
  window.localStorage.removeItem(createDraftStorageKey(userId, scope))
}

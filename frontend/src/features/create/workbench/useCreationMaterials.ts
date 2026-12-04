import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import { uploadImage, uploadReferenceAudio } from '@/api/client'
import { emptySlot, type CreateFrameSlot as FrameSlot, type WorkflowInputType } from '@/shared/lib/create-draft'
import { useAppStore } from '@/stores/app'
import type { SlotDescriptor } from './CreateSlotsTrack.vue'

export type AudioMode = 'none' | 'generate' | 'reference'

export interface ReferenceAudio {
  file?: File
  uploadId?: string
  fileName: string
  localFileId?: string
}

interface MaterialOptions {
  mode: Ref<WorkflowInputType>
  maxImages: () => number
  minImages: () => number
  assets: () => ReadonlyArray<{ id: string; name: string; url?: string }>
}

export function frameReady(slot: FrameSlot) {
  return Boolean(slot.file || slot.uploadId || slot.assetId)
}

export function useCreationMaterials(options: MaterialOptions) {
  const app = useAppStore()
  const audioMode = ref<AudioMode>('none')
  const referenceAudio = ref<ReferenceAudio | null>(null)
  const firstFrame = ref<FrameSlot>(emptySlot())
  const lastFrame = ref<FrameSlot>(emptySlot())
  const extraFrames = ref<FrameSlot[]>([])
  const multiFrames = ref<FrameSlot[]>([emptySlot()])

  const activeSlotKey = ref<string | null>(null)
  const pickingSlotRef = ref<FrameSlot | null>(null)
  const assetDialogOpen = computed({
    get: () => pickingSlotRef.value !== null,
    set: (open: boolean) => {
      if (!open) pickingSlotRef.value = null
    },
  })
  const materialSignature = computed(() => JSON.stringify({
    first: firstFrame.value.uploadId || firstFrame.value.assetId || (firstFrame.value.file ? `local:${firstFrame.value.fileName || 'image'}` : ''),
    last: lastFrame.value.uploadId || lastFrame.value.assetId || (lastFrame.value.file ? `local:${lastFrame.value.fileName || 'image'}` : ''),
    extras: extraFrames.value.map((slot) => slot.uploadId || slot.assetId || (slot.file ? `local:${slot.fileName || 'image'}` : '')),
    refs: multiFrames.value.map((slot) => slot.uploadId || slot.assetId || (slot.file ? `local:${slot.fileName || 'image'}` : '')),
    audio: referenceAudio.value?.uploadId || (referenceAudio.value?.file ? `local:${referenceAudio.value.fileName}` : ''),
  }))

  function openMaterialPicker() {
    if (options.mode.value === 'text') {
      app.notify('文生视频只需提示词。切换到首尾帧或多图后可添加素材。')
      return
    }
    if (options.mode.value === 'first_last') {
      const slot = !frameReady(firstFrame.value)
        ? firstFrame.value
        : !frameReady(lastFrame.value)
          ? lastFrame.value
          : lastFrame.value
      pickingSlotRef.value = slot
      activeSlotKey.value = !frameReady(firstFrame.value) ? 'first' : 'last'
      return
    }
    const empty = multiFrames.value.find((slot) => !frameReady(slot))
    if (empty) {
      pickingSlotRef.value = empty
      return
    }
    if (multiFrames.value.length < options.maxImages()) {
      addMulti()
      pickingSlotRef.value = multiFrames.value[multiFrames.value.length - 1] ?? null
      return
    }
    pickingSlotRef.value = multiFrames.value[multiFrames.value.length - 1] ?? null
  }

  function fillSlot(slot: FrameSlot, payload: {
    assetId?: string
    fileName?: string
    previewUrl?: string
    file?: File
    uploadId?: string
  }) {
    if (slot.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(slot.previewUrl)
    slot.uploaded = true
    slot.assetId = payload.assetId ?? ''
    slot.fileName = payload.fileName
    slot.previewUrl = payload.previewUrl
    slot.file = payload.file
    slot.uploadId = payload.uploadId
    slot.localFileId = payload.file ? Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16)).join('-') : undefined
  }

  function handleSlotClick(descriptor: SlotDescriptor) {
    const slot = descriptor.slot
    if (!slot) return
    // Filled slots can be replaced by opening the picker again.
    pickingSlotRef.value = slot
    activeSlotKey.value = descriptor.key
  }

  function clearFrameSlot(slot: FrameSlot) {
    if (slot.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(slot.previewUrl)
    slot.uploaded = false
    slot.assetId = ''
    slot.picking = false
    slot.previewUrl = undefined
    slot.fileName = undefined
    slot.file = undefined
    slot.uploadId = undefined
    slot.localFileId = undefined
  }

  function handleClearSlot(descriptor: SlotDescriptor) {
    const slot = descriptor.slot
    if (!slot) return
    clearFrameSlot(slot)
    if (activeSlotKey.value === descriptor.key) activeSlotKey.value = null
    app.notify('已清除，可重新上传或选取')
  }

  function confirmAssetPick(assetId: string) {
    if (!pickingSlotRef.value) return
    const asset = options.assets().find((item) => item.id === assetId)
    fillSlot(pickingSlotRef.value, { assetId, previewUrl: asset?.url })
    pickingSlotRef.value = null
    app.notify(`已装入素材: ${asset?.name ?? '图片'}`)
  }

  function confirmLocalUpload(payload: { file: File; fileName: string; previewUrl: string }) {
    if (!pickingSlotRef.value) return
    fillSlot(pickingSlotRef.value, {
      file: payload.file,
      fileName: payload.fileName,
      previewUrl: payload.previewUrl,
    })
    pickingSlotRef.value = null
    app.notify(`已装入素材: ${payload.fileName}`)
  }

  function addMulti() {
    if (multiFrames.value.length >= options.maxImages()) return
    multiFrames.value.push(emptySlot())
  }

  async function ensureSlotUpload(slot: FrameSlot): Promise<{ type: 'upload' | 'asset'; id: string }> {
    if (slot.uploadId) return { type: 'upload', id: slot.uploadId }
    if (slot.file) {
      const uploaded = await uploadImage(slot.file)
      slot.uploadId = uploaded.id
      if (slot.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(slot.previewUrl)
      slot.previewUrl = uploaded.url
      slot.file = undefined
      slot.localFileId = undefined
      return { type: 'upload', id: uploaded.id }
    }
    if (slot.assetId) return { type: 'asset', id: slot.assetId }
    throw new Error('请先上传或选择图片')
  }

  function selectReferenceAudio(file: File) {
    referenceAudio.value = { file, fileName: file.name, localFileId: Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16)).join('-') }
  }

  function clearReferenceAudio() {
    referenceAudio.value = null
  }

  async function ensureReferenceAudioUpload(): Promise<{ type: 'upload'; id: string }> {
    const selected = referenceAudio.value
    if (!selected) throw new Error('请先上传参考音频')
    if (selected.uploadId) return { type: 'upload', id: selected.uploadId }
    if (!selected.file) throw new Error('参考音频文件不可用，请重新上传')
    const uploaded = await uploadReferenceAudio(selected.file)
    selected.uploadId = uploaded.id
    selected.file = undefined
    selected.localFileId = undefined
    return { type: 'upload', id: uploaded.id }
  }

  async function resolveSourcePayload(): Promise<Record<string, unknown> | undefined> {
    const sourceMeta: Record<string, unknown> = {}

    if (options.mode.value === 'first_last') {
      if (!frameReady(firstFrame.value) || !frameReady(lastFrame.value)) throw new Error('请先上传或选择首帧和尾帧图片')
      sourceMeta.first = await ensureSlotUpload(firstFrame.value)
      sourceMeta.last = await ensureSlotUpload(lastFrame.value)
    }
    else if (options.mode.value === 'multi_image') {
      const refs = []
      for (const slot of multiFrames.value) {
        if (frameReady(slot)) refs.push(await ensureSlotUpload(slot))
      }
      if (refs.length < Math.max(options.minImages(), 1)) throw new Error(`请至少选择 ${Math.max(options.minImages(), 1)} 张参考图`)
      sourceMeta.refs = refs
    }
    if (audioMode.value === 'reference') sourceMeta.audio = await ensureReferenceAudioUpload()
    return Object.keys(sourceMeta).length ? sourceMeta : undefined
  }

  // Estimate the selected visual reference count without uploading local files.
  // Pending references are opaque placeholders used only for capability routing;
  // submission uploads and validates the actual source ownership.
  function estimateSourceMeta(): Record<string, unknown> | undefined {
    if (options.mode.value === 'text') return undefined
    const refFor = (slot: FrameSlot, index: number) => ({
      type: slot.uploadId ? 'upload' : slot.assetId ? 'asset' : 'pending',
      id: slot.uploadId || slot.assetId || `pending-image-${index + 1}`,
    })
    if (options.mode.value === 'first_last') {
      const refs: Record<string, unknown> = {}
      if (frameReady(firstFrame.value)) refs.first = refFor(firstFrame.value, 0)
      if (frameReady(lastFrame.value)) refs.last = refFor(lastFrame.value, 1)
      return Object.keys(refs).length ? refs : undefined
    }
    const refs = multiFrames.value.filter(frameReady).map(refFor)
    return refs.length ? { refs } : undefined
  }

  onBeforeUnmount(() => {
    for (const slot of [firstFrame.value, lastFrame.value, ...extraFrames.value, ...multiFrames.value]) {
      if (slot.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(slot.previewUrl)
    }
  })

  return {
    audioMode, referenceAudio, firstFrame, lastFrame, extraFrames, multiFrames,
    activeSlotKey, assetDialogOpen, materialSignature, openMaterialPicker,
    handleSlotClick, handleClearSlot, confirmAssetPick, confirmLocalUpload, addMulti,
    ensureSlotUpload, selectReferenceAudio, clearReferenceAudio, resolveSourcePayload, estimateSourceMeta,
  }
}

import { computed, onBeforeUnmount, onMounted, shallowRef, watch, type Ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { clearCreateDraftFiles, loadCreateDraftFiles, saveCreateDraftFiles, type CreateDraftFiles } from '@/shared/lib/create-draft-files'
import { CreateDraftConflictError, type CreateFrameSlot } from '@/shared/lib/create-draft'
import type { ReferenceAudio } from './useCreationMaterials'

export function useCreationDraftFiles(options: {
  ownerId: string
  enabled: () => boolean
  isOwner: () => boolean
  slots: () => CreateFrameSlot[]
  audio: Ref<ReferenceAudio | null>
  persist: () => void
  conflicted: () => boolean
  hasUnsavedChanges: () => boolean
}) {
  const restoring = shallowRef(false)
  const saving = shallowRef(false)
  const error = shallowRef('')
  let disposed = false
  let revision = 0
  let restoreRevision = 0
  let scheduledSignature: string | undefined
  let pending: Promise<boolean> = Promise.resolve(true)
  let restoration: Promise<void> = Promise.resolve()
  const localFiles = () => {
    const entries: CreateDraftFiles = []
    for (const slot of options.slots()) {
      if (slot.localFileId && slot.file) entries.push({ id: slot.localFileId, file: slot.file })
    }
    const audio = options.audio.value
    if (audio?.localFileId && audio.file) entries.push({ id: audio.localFileId, file: audio.file })
    return entries
  }
  const unresolved = () => options.slots().some((slot) => slot.localFileId && !slot.file && !slot.uploadId && !slot.assetId)
    || !!(options.audio.value?.localFileId && !options.audio.value.file && !options.audio.value.uploadId)
  const notice = computed(() => {
    if (!options.enabled()) return ''
    if (options.conflicted()) return new CreateDraftConflictError().message
    if (restoring.value) return '正在恢复草稿素材…'
    if (error.value) return error.value
    if (saving.value) return '正在保留草稿素材…'
    return localFiles().length ? '素材已保留在此浏览器，可稍后继续创作。' : ''
  })

  function save(): Promise<boolean> {
    if (restoring.value) return pending
    try { options.persist() }
    catch (cause) {
      if (!(cause instanceof CreateDraftConflictError)) error.value = '草稿未能保留，请检查浏览器存储后重试，或先提交当前创作。'
      return Promise.resolve(false)
    }
    if (options.conflicted()) return Promise.resolve(true)
    if (!options.enabled() || !options.ownerId) return Promise.resolve(true)
    if (unresolved()) return Promise.resolve(false)
    const files = localFiles()
    const signature = files.map((entry) => entry.id).join(',')
    if (signature === scheduledSignature) return pending
    scheduledSignature = signature
    const request = ++revision
    const restorationAtSave = restoreRevision
    saving.value = true
    pending = pending.then(async () => {
      try {
        if (options.conflicted() || restorationAtSave !== restoreRevision) return false
        await saveCreateDraftFiles(options.ownerId, files)
        if (request === revision) error.value = ''
        return true
      } catch {
        if (!files.length) { if (request === revision) error.value = ''; return true }
        if (request === revision) {
          scheduledSignature = undefined
          error.value = '素材未能保留，离开或刷新后可能需要重新选择。可检查浏览器存储后重试，或先提交当前创作。'
        }
        return false
      } finally { if (request === revision) saving.value = false }
    })
    return pending
  }

  function restore() {
    const request = ++restoreRevision
    restoring.value = false
    error.value = ''
    scheduledSignature = undefined
    const slots = options.slots().filter((slot) => slot.localFileId && !slot.uploadId && !slot.assetId)
    const audio = options.audio.value
    if (!options.enabled() || (!slots.length && !audio?.localFileId)) return
    restoring.value = true
    restoration = (async () => {
      try {
        const files = new Map((await loadCreateDraftFiles(options.ownerId)).map((entry) => [entry.id, entry.file]))
        if (disposed || request !== restoreRevision || !options.enabled() || !options.isOwner()) return
        for (const slot of slots) {
          const file = files.get(slot.localFileId!)
          if (!file) continue
          slot.file = file
          slot.fileName = file.name
          if (slot.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(slot.previewUrl)
          slot.previewUrl = URL.createObjectURL(file)
          slot.uploaded = true
        }
        if (audio?.localFileId && options.audio.value === audio) audio.file = files.get(audio.localFileId)
        error.value = unresolved() ? '部分草稿素材未能恢复，请重新选择缺少的图片或参考音频后继续。' : ''
        if (!unresolved()) scheduledSignature = localFiles().map((entry) => entry.id).join(',')
      } catch {
        if (!disposed && request === restoreRevision) error.value = '草稿素材未能恢复，请检查浏览器存储后重试，或重新选择素材。'
      } finally { if (request === restoreRevision) restoring.value = false }
    })()
  }

  async function clear() {
    restoreRevision++
    restoring.value = false
    const request = ++revision
    scheduledSignature = undefined
    pending = pending.then(async () => {
      try { await clearCreateDraftFiles(options.ownerId); return true }
      catch { return false }
      finally { if (request === revision) saving.value = false }
    })
    await pending
  }

  async function retry() {
    if (unresolved()) { restore(); await restoration }
    scheduledSignature = undefined
    await save()
  }

  function beforeUnload(event: BeforeUnloadEvent) {
    if (options.enabled() && ((options.conflicted() && options.hasUnsavedChanges()) || (localFiles().length && (saving.value || error.value)))) event.preventDefault()
  }
  watch(() => [options.enabled(), ...options.slots().map((slot) => slot.file), options.audio.value?.file], () => {
    if (options.enabled() && !restoring.value) void save()
  }, { flush: 'post' })
  onBeforeRouteLeave(async () => {
    await restoration
    const saved = await save()
    return !options.isOwner() || saved || window.confirm(options.conflicted()
      ? '其他标签页已有更新，本页修改尚未保存。离开将放弃本页修改，是否继续？'
      : '草稿素材尚未完整保留，离开后可能需要重新选择。是否仍要离开？')
  })
  onMounted(() => window.addEventListener('beforeunload', beforeUnload))
  onBeforeUnmount(() => { disposed = true; window.removeEventListener('beforeunload', beforeUnload) })
  return { restoring, notice, error, save, restore, clear, retry }
}

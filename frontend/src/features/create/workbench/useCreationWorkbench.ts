import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { estimateTask, fetchCreationCatalog, fetchCreationOptions, type CreationCatalog, type CreationOptions } from '@/api/client'
import type { DirectorShotInput } from '@/api/director'
import { useGuidedCreation } from '@/features/guides/useGuidedCreation'
import { directorDraftScope, useDirectorCreation } from '@/features/director/useDirectorCreation'
import { clearCreateDraft, createDraftStorageKey, CreateDraftConflictError, emptyCreateDraft, emptySlot, loadCreateDraft, MAX_REF_IMAGES, saveCreateDraft, serializeCreateDraft, type CreateDraft, type CreateFrameSlot as FrameSlot, type ImageVariant, type WorkflowInputType } from '@/shared/lib/create-draft'
import { useAppStore } from '@/stores/app'
import { useAuthStore } from '@/stores/auth'
import { frameReady, useCreationMaterials } from './useCreationMaterials'
import { useCreationDraftFiles } from './useCreationDraftFiles'
import { apiErrorMessage, creationErrorMessage, useCreationSubmission } from './useCreationSubmission'

export function useCreationWorkbench() {
  const router = useRouter()
  const route = useRoute()
  const app = useAppStore()
  const auth = useAuthStore()
  // Keep the mounted draft's owner even while logout clears the auth store.
  const draftOwnerId = auth.user?.id || ''

  const workflowInputType = ref<WorkflowInputType>('text')
  const imageVariant = computed<ImageVariant>(() => workflowInputType.value === 'multi_image' ? 'multi' : 'keyframes')
  const prompt = ref('')
  const ratio = ref('9:16')
  const durationSec = ref('15')
  const resolution = ref('768P')
  const selectedCarrierId = ref('')
  const selectedModelId = ref('')

  const catalog = ref<CreationCatalog>({ modes: [], carriers: [], models: [] })
  const catalogLoaded = ref(false)
  const catalogError = ref('')
  const optionsError = ref('')
  const creationOptions = ref<CreationOptions>({
    durations: [], resolutions: [], aspectRatios: [], supportsGeneratedAudio: false,
    minImages: 0, maxImages: 0, defaultDuration: 5, defaultResolution: '768P',
  })
  const draftReady = ref(false)
  const draftConflict = shallowRef(false)
  let storedDraft: string | null = null
  let estimateRequest = 0
  let optionsRequest = 0
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let persistedDraft = ''

  const prefOpen = ref(true)

  const workflowOrder: Record<WorkflowInputType, number> = { text: 0, multi_image: 1, first_last: 2 }
  const creationModes = computed(() => catalog.value.modes
    .filter((item) => item.enabled && item.inputType !== 'unsupported')
    .sort((left, right) => workflowOrder[left.inputType as WorkflowInputType] - workflowOrder[right.inputType as WorkflowInputType])
    .map((item) => ({ inputType: item.inputType as WorkflowInputType, name: item.name })))
  const activeModeId = computed(() => catalog.value.modes.find((item) => item.inputType === workflowInputType.value && item.enabled)?.id || '')
  const modeModels = computed(() => catalog.value.models.filter((item) => item.inputTypes.includes(workflowInputType.value)))
  const visibleModels = computed(() => modeModels.value.filter((item) => !selectedCarrierId.value || item.carrierId === selectedCarrierId.value))
  const visibleCarriers = computed(() => catalog.value.carriers.filter((carrier) => modeModels.value.some((model) => model.carrierId === carrier.id)))
  const durationOptions = computed(() => creationOptions.value.durations.map(String))
  const maxReferenceImages = computed(() => creationOptions.value.maxImages || MAX_REF_IMAGES)
  const parsedDuration = computed(() => Number(durationSec.value))

  const durationValid = computed(() => durationOptions.value.includes(durationSec.value))
  const generationUnavailable = computed(() => catalogLoaded.value && !catalogError.value && !optionsError.value && !optionsLoading.value && (!activeModeId.value || !visibleModels.value.length || !creationOptions.value.durations.length))
  const quotedCost = ref<number | null>(null)

  const estimateLoading = ref(false)
  const estimateError = ref('')
  const optionsLoading = ref(false)

  const {
    audioMode, referenceAudio, firstFrame, lastFrame, extraFrames, multiFrames,
    activeSlotKey, assetDialogOpen, materialSignature, openMaterialPicker,
    handleSlotClick, handleClearSlot, confirmAssetPick, confirmLocalUpload, addMulti,
    ensureSlotUpload, selectReferenceAudio, clearReferenceAudio, resolveSourcePayload, estimateSourceMeta,
  } = useCreationMaterials({
    mode: workflowInputType, maxImages: () => maxReferenceImages.value,
    minImages: () => creationOptions.value.minImages, assets: () => availableAssets.value,
  })
  const generateAudio = computed(() => audioMode.value !== 'none')
  const { loading, pendingCreation, submissionError, recoveryError, submit, restorePendingCreation, recoverSubmission } = useCreationSubmission({
    canSubmit: () => canSubmit.value,
    isSaving: () => director.saving.value,
    persistDraft: () => { assertDraftCurrent(); persistDraft() },
    prepare: async () => {
      const sourceMeta = await resolveSourcePayload()
      return {
        modeId: activeModeId.value, carrierId: selectedCarrierId.value || undefined, modelId: selectedModelId.value || undefined,
        durationSec: parsedDuration.value, resolution: resolution.value, aspectRatio: ratio.value,
        generateAudio: generateAudio.value, title: buildTaskTitle(), prompt: prompt.value.trim(), sourceMeta,
        ...(director.context.value ? { directorContext: { ...director.context.value } } : {}),
      }
    },
    accepted: (userId, pending) => {
      draftReady.value = false
      if (saveTimer) clearTimeout(saveTimer)
      if (!pending.payload.directorContext && window.localStorage.getItem(createDraftStorageKey(userId)) !== storedDraft) return
      app.draftPrompt = ''
      prompt.value = ''
      clearCreateDraft(userId, directorDraftScope(pending.payload.directorContext))
      if (!pending.payload.directorContext) void draftFiles.clear()
    },
    directorConflict: () => {
      persistDraft()
      director.context.value = null
      draftReady.value = false
      void director.load()
    },
  })

  const tutorial = useGuidedCreation({
    mode: workflowInputType, prompt, duration: durationSec, resolution, ratio, catalog, catalogLoaded,
    hasMaterials: () => [firstFrame.value, lastFrame.value, ...extraFrames.value, ...multiFrames.value].some(frameReady) || referenceAudio.value !== null,
    disableAudio: () => { audioMode.value = 'none' },
  })
  const director = useDirectorCreation({
    ownerId: draftOwnerId, catalog, pending: pendingCreation,
    blocked: () => draftConflict.value || loading.value || draftFiles.restoring.value || !!recoveryError.value || !catalogLoaded.value || !!catalogError.value,
    persist: persistDraft,
    refreshPending: restorePendingCreation,
    apply: (draft) => { applyCreationDraft(draft); activeSlotKey.value = null; void loadCreationOptions() },
    reset: applyDraftFromStorage,
    prepareShot: prepareDirectorShot,
  })
  const availableAssets = computed(() => director.context.value ? director.referenceAssets.value : app.assets)
  const draftFiles = useCreationDraftFiles({
    ownerId: draftOwnerId, enabled: () => draftReady.value && !director.scope.value,
    isOwner: () => auth.user?.id === draftOwnerId,
    slots: () => [firstFrame.value, lastFrame.value, ...extraFrames.value, ...multiFrames.value],
    audio: referenceAudio, persist: persistDraft,
    conflicted: () => draftConflict.value,
    hasUnsavedChanges: () => draftSignature() !== persistedDraft,
  })

  async function applyTutorial() {
    tutorial.apply()
    await loadCreationOptions()
  }

  const canSubmit = computed(() => {
    if (draftConflict.value) return false
    return !draftFiles.restoring.value && !pendingCreation.value && !recoveryError.value && quotedCost.value !== null && !estimateLoading.value && !estimateError.value && auth.balance >= quotedCost.value && catalogLoaded.value && !catalogError.value && !optionsError.value && !tutorial.invalid.value && !tutorial.unavailable.value && !generationUnavailable.value && !optionsLoading.value && durationValid.value && prompt.value.trim().length > 0
      && (workflowInputType.value === 'text' || hasRequiredImageInput.value)
      && (audioMode.value !== 'reference' || !!(referenceAudio.value?.file || referenceAudio.value?.uploadId))
      && (!director.requested.value || !!director.context.value)
      && (!director.context.value || audioMode.value !== 'reference')
      && !director.saving.value && !director.needsReapply.value
  })

  const hasRequiredImageInput = computed(() => {
    if (workflowInputType.value === 'text') return false
    if (imageVariant.value === 'keyframes') return frameReady(firstFrame.value) && frameReady(lastFrame.value)
    return multiFrames.value.filter((slot) => frameReady(slot)).length >= Math.max(creationOptions.value.minImages, 1)
  })

  const preparationHint = computed(() => {
    if (draftFiles.restoring.value) return '正在恢复草稿素材…'
    if (workflowInputType.value === 'first_last' && !hasRequiredImageInput.value) return '请先准备首帧与尾帧各一张图片，再查看费用。'
    if (workflowInputType.value === 'multi_image' && !hasRequiredImageInput.value) return `请先准备至少 ${Math.max(creationOptions.value.minImages, 1)} 张参考图，再查看费用。`
    if (audioMode.value === 'reference' && !referenceAudio.value?.file && !referenceAudio.value?.uploadId) return '请先选择参考音频文件。'
    return ''
  })
  const canEstimate = computed(() => {
    if (draftConflict.value) return false
    if (!prompt.value.trim() || !durationValid.value || !!preparationHint.value || generationUnavailable.value) return false
    if (workflowInputType.value === 'text') return true
    return hasRequiredImageInput.value
  })
  const submitHint = computed(() => {
    if (director.saving.value) return '正在保存镜头素材与参数，请稍候再提交生成。'
    if (director.needsReapply.value) return '请先重新读取并应用镜头，核对后再保存或生成。'
    if (director.requested.value && !director.context.value) return '请先应用镜头到创作，再确认素材与费用。'
    if (director.context.value && audioMode.value === 'reference') return '导演台暂不支持参考音频，请选择不使用音频或自动生成音频。'
    if (preparationHint.value) return preparationHint.value
    if (quotedCost.value !== null && auth.balance < quotedCost.value) return '余额不足，请前往钱包查看余额或使用兑换码。在线充值暂未开放。'
    if (!prompt.value.trim()) return '请填写这一镜的画面描述，再提交任务。'
    return ''
  })

  function taskStamp() {
    const now = new Date()
    const pad = (value: number) => String(value).padStart(2, '0')
    return `${pad(now.getMonth() + 1)}${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`
  }

  function buildTaskTitle() {
    const titles: Record<WorkflowInputType, string> = { text: '文生', first_last: '首尾帧', multi_image: '多图' }
    return `${titles[workflowInputType.value]} ${taskStamp()}`
  }

  async function prepareDirectorShot(isCurrent: () => boolean): Promise<DirectorShotInput> {
    if (audioMode.value === 'reference') throw new Error('导演台暂不支持参考音频')
    // Freeze public settings before uploads. Incomplete references are valid
    // planning data; submission still validates the full creation capabilities.
    const input: DirectorShotInput = {
      prompt: prompt.value.trim(), modeId: activeModeId.value, carrierId: selectedCarrierId.value,
      modelId: selectedModelId.value, durationSec: Number.isFinite(parsedDuration.value) ? parsedDuration.value : 0,
      resolution: resolution.value, aspectRatio: ratio.value, generateAudio: generateAudio.value, sourceMeta: {},
    }
    const inputType = workflowInputType.value
    const first = firstFrame.value
    const last = lastFrame.value
    const extras = [...extraFrames.value]
    const refs = [...multiFrames.value]
    async function resolve(slot: FrameSlot) {
      if (!isCurrent()) throw new Error('镜头上下文已变化')
      const source = await ensureSlotUpload(slot)
      if (!isCurrent()) throw new Error('镜头上下文已变化')
      return source
    }
    if (inputType === 'first_last') {
      if (frameReady(first)) input.sourceMeta.first = await resolve(first)
      if (frameReady(last)) input.sourceMeta.last = await resolve(last)
      if (extras.some(frameReady)) {
        input.sourceMeta.extras = []
        for (const slot of extras.filter(frameReady)) input.sourceMeta.extras.push(await resolve(slot))
      }
    } else if (inputType === 'multi_image') {
      input.sourceMeta.refs = []
      for (const slot of refs.filter(frameReady)) input.sourceMeta.refs.push(await resolve(slot))
    }
    return input
  }

  function creationOptionsErrorMessage(error: unknown) {
    const response = (error as { response?: { status?: number; data?: { code?: string } } }).response
    const code = response?.data?.code
    if (code === 'SUPPLY_UNAVAILABLE') return '当前生成能力暂不可用，请稍后重新加载，或联系帮助与工单。'
    if (code === 'UNAVAILABLE_COMBINATION') return '当前模型或参数组合暂不可用，请调整选择或稍后重新加载。'
    if (code === 'STORAGE_UNAVAILABLE') return '素材与成片存储暂不可用，请稍后重新加载。'
    if (!response) return '无法连接生成服务，请检查网络后重新加载。'
    if (response.status && response.status >= 500) return '生成服务暂时异常，请稍后重新加载。'
    return '生成选项暂不可用，请重新加载后再试。'
  }

  async function refreshEstimate() {
    const request = ++estimateRequest
    quotedCost.value = null
    estimateError.value = ''
    if (draftConflict.value) { estimateLoading.value = false; return }
    if (optionsLoading.value) {
      estimateLoading.value = true
      return
    }
    if (!activeModeId.value || !durationValid.value || !resolution.value || !ratio.value || preparationHint.value) {
      estimateLoading.value = false
      return
    }
    estimateLoading.value = true
    try {
      const result = await estimateTask({ modeId: activeModeId.value, carrierId: selectedCarrierId.value || undefined, modelId: selectedModelId.value || undefined, durationSec: parsedDuration.value, resolution: resolution.value, aspectRatio: ratio.value, generateAudio: generateAudio.value, sourceMeta: estimateSourceMeta() })
      if (request !== estimateRequest) return
      quotedCost.value = result.available ? result.billing.estimatedTotal : null
      if (!result.available) estimateError.value = '当前模型或参数组合暂不可用，请调整参数后重新估价。'
    } catch (error) {
      if (request === estimateRequest) estimateError.value = creationErrorMessage(error, '费用预估失败，请检查网络后重试。确认费用后才能提交。')
    } finally {
      if (request === estimateRequest) estimateLoading.value = false
    }
  }

  async function loadCreationOptions() {
    const request = ++optionsRequest
    optionsError.value = ''
    estimateRequest += 1
    quotedCost.value = null
    estimateError.value = ''
    if (!activeModeId.value) {
      optionsLoading.value = false
      estimateLoading.value = false
      creationOptions.value = { durations: [], resolutions: [], aspectRatios: [], supportsGeneratedAudio: false, minImages: 0, maxImages: 0, defaultDuration: 5, defaultResolution: '768P' }
      return
    }
    optionsLoading.value = true
    estimateLoading.value = true
    try {
      const next = await fetchCreationOptions(activeModeId.value, selectedModelId.value || undefined)
      if (request !== optionsRequest) return
      creationOptions.value = next
      tutorial.checkOptions(next)
      if (!next.durations.includes(parsedDuration.value)) durationSec.value = String(next.defaultDuration || next.durations[0] || 5)
      if (!next.resolutions.includes(resolution.value)) resolution.value = next.defaultResolution || next.resolutions[0] || '768P'
      if (!next.aspectRatios.includes(ratio.value)) ratio.value = next.aspectRatios[0] || '16:9'
      if (!next.supportsGeneratedAudio) {
        audioMode.value = 'none'
        clearReferenceAudio()
      }
    } catch (error) {
      if (request !== optionsRequest) return
      optionsError.value = creationOptionsErrorMessage(error)
      creationOptions.value = { durations: [], resolutions: [], aspectRatios: [], supportsGeneratedAudio: false, minImages: 0, maxImages: 0, defaultDuration: 5, defaultResolution: '768P' }
    } finally {
      if (request === optionsRequest) {
        optionsLoading.value = false
        void refreshEstimate()
      }
    }
  }

  async function loadCreationCatalog() {
    catalogLoaded.value = false
    catalogError.value = ''
    try {
      catalog.value = await fetchCreationCatalog()
      if (!tutorial.requested.value && !creationModes.value.some((item) => item.inputType === workflowInputType.value)) {
        const fallback = creationModes.value[0]
        if (fallback) workflowInputType.value = fallback.inputType
      }
      await loadCreationOptions()
    } catch (error) {
      catalogError.value = '创作目录加载失败，请检查网络后重新加载。'
      app.notify(apiErrorMessage(error, '加载创作目录失败'))
    } finally {
      catalogLoaded.value = true
    }
  }

  function applyDraftFromStorage() {
    if (!director.scope.value) {
      try { storedDraft = window.localStorage.getItem(createDraftStorageKey(draftOwnerId)) }
      catch { storedDraft = null }
      draftConflict.value = false
    }
    const plazaPrompt = app.draftPrompt.trim()
    const saved = loadCreateDraft(draftOwnerId, director.scope.value)
    if (saved) {
      applyCreationDraft(saved)
      prompt.value = plazaPrompt || saved.prompt
    }
    else {
      prompt.value = plazaPrompt
    }
    if (plazaPrompt) app.draftPrompt = ''
    applyModeFromRoute()
    draftFiles.restore()
  }

  function applyCreationDraft(saved: CreateDraft) {
    workflowInputType.value = saved.workflowInputType
    ratio.value = saved.ratio
    durationSec.value = saved.durationSec
    resolution.value = saved.resolution
    selectedCarrierId.value = saved.carrierId || ''
    selectedModelId.value = saved.modelId || ''
    audioMode.value = saved.audioMode || 'none'
    referenceAudio.value = saved.referenceAudioId || saved.referenceAudioLocalId
      ? { uploadId: saved.referenceAudioId, localFileId: saved.referenceAudioLocalId, fileName: saved.referenceAudioName || '已保存参考音频' }
      : null
    firstFrame.value = { ...saved.firstFrame, picking: false }
    lastFrame.value = { ...saved.lastFrame, picking: false }
    extraFrames.value = saved.extraFrames.map((slot) => ({ ...slot, picking: false }))
    multiFrames.value = saved.multiFrames.length ? saved.multiFrames.map((slot) => ({ ...slot, picking: false })) : [emptySlot()]
    prompt.value = saved.prompt
    draftReady.value = true
  }

  function applyModeFromRoute() {
    if (director.context.value) return
    const mode = route.query.mode
    if (mode === 'text' || mode === 'multi_image' || mode === 'first_last') workflowInputType.value = mode
  }

  function currentDraft() {
    return {
      workflowInputType: workflowInputType.value,
      prompt: prompt.value,
      ratio: ratio.value,
      durationSec: durationSec.value,
      resolution: resolution.value,
      carrierId: selectedCarrierId.value || undefined,
      modelId: selectedModelId.value || undefined,
      audioMode: audioMode.value,
      referenceAudioId: referenceAudio.value?.uploadId,
      referenceAudioName: referenceAudio.value?.fileName,
      referenceAudioLocalId: referenceAudio.value?.localFileId,
      firstFrame: firstFrame.value,
      lastFrame: lastFrame.value,
      extraFrames: extraFrames.value,
      multiFrames: multiFrames.value,
    }
  }

  function draftSignature() {
    return JSON.stringify([director.scope.value, serializeCreateDraft(currentDraft())])
  }

  function persistDraft() {
    if (!draftReady.value) return
    const signature = draftSignature()
    if (signature === persistedDraft) return
    assertDraftCurrent()
    saveCreateDraft(draftOwnerId, currentDraft(), director.scope.value)
    if (!director.scope.value) storedDraft = window.localStorage.getItem(createDraftStorageKey(draftOwnerId))
    persistedDraft = signature
  }

  function assertDraftCurrent() {
    if (!director.scope.value && (draftConflict.value || window.localStorage.getItem(createDraftStorageKey(draftOwnerId)) !== storedDraft)) {
      draftConflict.value = true
      throw new CreateDraftConflictError()
    }
  }

  function checkDraftConflict(event: StorageEvent) {
    if (!draftReady.value || director.scope.value || event.storageArea !== window.localStorage) return
    if (event.key !== null && event.key !== createDraftStorageKey(draftOwnerId)) return
    if (window.localStorage.getItem(createDraftStorageKey(draftOwnerId)) !== storedDraft) {
      draftConflict.value = true
      estimateRequest += 1
      quotedCost.value = null
      estimateLoading.value = false
    }
  }

  async function reloadDraft() {
    if (loading.value || director.scope.value || auth.user?.id !== draftOwnerId) return
    if (draftSignature() !== persistedDraft && !window.confirm('读取最新草稿会替换本页尚未保存的输入和素材。是否继续？')) return
    draftReady.value = false
    if (saveTimer) clearTimeout(saveTimer)
    for (const slot of [firstFrame.value, lastFrame.value, ...extraFrames.value, ...multiFrames.value]) {
      if (slot.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(slot.previewUrl)
    }
    storedDraft = window.localStorage.getItem(createDraftStorageKey(draftOwnerId))
    applyCreationDraft(loadCreateDraft(draftOwnerId) || emptyCreateDraft())
    persistedDraft = draftSignature()
    draftConflict.value = false
    activeSlotKey.value = null
    draftFiles.restore()
    await loadCreationOptions()
  }

  function scheduleDraftSave() {
    if (!draftReady.value) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => { void draftFiles.save() }, 320)
  }

  function saveDraft() { void draftFiles.save() }

  onMounted(() => {
    window.addEventListener('pagehide', saveDraft)
    window.addEventListener('storage', checkDraftConflict)
    restorePendingCreation()
    director.restorePending()
    applyDraftFromStorage()
    if (!director.requested.value) tutorial.initialize()
    draftReady.value = true
    void loadCreationCatalog()
    void (async () => {
      try {
        await app.loadProjects()
        if (app.currentProjectId) await app.loadProjectTree(app.currentProjectId)
      } catch {
        if (auth.user?.id === draftOwnerId) app.notify('暂时无法加载作品素材，你仍可上传本地文件')
      }
    })()
  })

  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', saveDraft)
    window.removeEventListener('storage', checkDraftConflict)
    if (saveTimer) clearTimeout(saveTimer)
    saveDraft()
    estimateRequest += 1
    optionsRequest += 1
  })

  watch([workflowInputType, prompt, ratio, durationSec, resolution, selectedCarrierId, selectedModelId, audioMode, referenceAudio, firstFrame, lastFrame, extraFrames, multiFrames], scheduleDraftSave, { deep: true })

  watch([activeModeId, selectedModelId], () => {
    quotedCost.value = null
    void loadCreationOptions()
  })

  watch([activeModeId, selectedCarrierId, selectedModelId, durationSec, resolution, ratio, generateAudio, materialSignature], () => {
    void refreshEstimate()
  })

  watch(audioMode, (next) => {
    if (next !== 'reference') clearReferenceAudio()
  })

  watch(selectedCarrierId, () => {
    // Draft restoration precedes the catalog request. An empty, not-yet-loaded
    // catalog must not clear an explicitly selected model.
    if (catalogLoaded.value && selectedModelId.value && !visibleModels.value.some((item) => item.id === selectedModelId.value)) selectedModelId.value = ''
  })

  watch(() => route.query.mode, applyModeFromRoute)
  watch(() => auth.user?.id, restorePendingCreation)

  watch(workflowInputType, () => {
    if (catalogLoaded.value && selectedModelId.value && !visibleModels.value.some((item) => item.id === selectedModelId.value)) selectedModelId.value = ''
    activeSlotKey.value = null
  })

  return {
    router, director, tutorial, catalogLoaded, catalogError, optionsError, optionsLoading,
    loading, pendingCreation, recoveryError, submissionError, audioMode, draftFiles,
    workflowInputType, imageVariant, creationModes, firstFrame, lastFrame, extraFrames,
    multiFrames, maxReferenceImages, activeSlotKey, prompt, quotedCost, estimateLoading,
    estimateError, preparationHint, submitHint, canSubmit, generationUnavailable, canEstimate,
    prefOpen, ratio, durationSec, resolution, durationOptions, creationOptions, visibleCarriers,
    visibleModels, selectedCarrierId, selectedModelId, referenceAudio, assetDialogOpen,
    applyTutorial, loadCreationCatalog, handleSlotClick, handleClearSlot, addMulti, submit,
    refreshEstimate, recoverSubmission, openMaterialPicker, selectReferenceAudio,
    clearReferenceAudio, confirmAssetPick, confirmLocalUpload, draftConflict, reloadDraft,
  }
}

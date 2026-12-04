<script setup lang="ts">
import { ArrowUpRight, BookOpen, FileText, Images, SquareStack } from 'lucide-vue-next'
import '@/features/create/workbench/studio.css'
import AssetPickDialog from '@/features/create/AssetPickDialog.vue'
import CreateComposerTools from '@/features/create/workbench/CreateComposerTools.vue'
import CreatePromptSubmit from '@/features/create/workbench/CreatePromptSubmit.vue'
import CreateSettingsPills from '@/features/create/workbench/CreateSettingsPills.vue'
import CreateSlotsTrack from '@/features/create/workbench/CreateSlotsTrack.vue'
import CreateWorkbenchToolbar from '@/features/create/workbench/CreateWorkbenchToolbar.vue'
import CreateAvailabilityNotice from '@/features/create/workbench/CreateAvailabilityNotice.vue'
import GuideCreationContext from '@/features/guides/GuideCreationContext.vue'
import DirectorCreationContext from '@/features/director/DirectorCreationContext.vue'
import { useCreationWorkbench } from '@/features/create/workbench/useCreationWorkbench'
import type { WorkflowInputType } from '@/shared/lib/create-draft'
import S2VButton from '@/shared/ui/S2VButton.vue'

const {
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
} = useCreationWorkbench()

const modeShortcutIcons: Record<WorkflowInputType, typeof FileText> = {
  text: FileText,
  first_last: SquareStack,
  multi_image: Images,
}
</script>

<template>
  <section class="s2v-page s2v-studio s2v-studio--composer">
    <div class="s2v-studio-topbar">
      <S2VButton size="sm" variant="ghost" @click="router.push('/app/works')">查看任务<ArrowUpRight class="h-4 w-4" /></S2VButton>
    </div>

    <DirectorCreationContext v-if="director.requested.value" :title="director.title.value" :applied="!!director.context.value" :loading="director.loading.value || !catalogLoaded" :blocked="loading || !!pendingCreation || !!recoveryError" :saving="director.saving.value" :can-save="director.canSave.value && audioMode !== 'reference'" :needs-reapply="director.needsReapply.value" :error="director.error.value" :notice="director.notice.value" :return-route="director.returnRoute.value" @apply="director.apply" @reload="director.load" @save="director.save" />

    <GuideCreationContext
      v-if="tutorial.requested.value && !director.requested.value"
      :guide="tutorial.guide.value" :shot="tutorial.shot.value"
      :invalid="tutorial.invalid.value" :unavailable="tutorial.unavailable.value"
      :applied="tutorial.applied.value" :adjusted="tutorial.adjusted.value"
      :loading="loading || optionsLoading || draftFiles.restoring.value"
      @apply="applyTutorial"
    />

    <header class="s2v-studio-hero">
      <div class="s2v-studio-tabs" role="tablist" aria-label="创作台切换">
        <button type="button" role="tab" aria-selected="true" class="on">创作</button>
        <button type="button" role="tab" aria-selected="false" disabled title="导演台在作品内进入">导演台</button>
      </div>
    </header>

    <CreateAvailabilityNotice
      v-if="(catalogError || optionsError) && optionsError !== '当前生成能力暂不可用，请稍后重新加载，或联系帮助与工单。'"
      :error="catalogError || optionsError"
      :loading="!catalogLoaded || optionsLoading"
      @retry="loadCreationCatalog"
    />

    <div class="s2v-studio-layout">
      <fieldset :disabled="loading || director.saving.value || draftFiles.restoring.value" class="s2v-studio-composer s2v-studio-form">
        <CreateWorkbenchToolbar
          :workflow-input-type="workflowInputType"
          :modes="creationModes"
          @update:workflow-input-type="workflowInputType = $event"
        />
        <CreateSlotsTrack
          v-if="workflowInputType !== 'text'"
          :variant="imageVariant"
          :first-frame="firstFrame"
          :last-frame="lastFrame"
          :extra-frames="extraFrames"
          :multi-frames="multiFrames"
          :max-images="maxReferenceImages"
          :active-slot-key="activeSlotKey"
          @slot-click="handleSlotClick"
          @clear-slot="handleClearSlot"
          @add-multi="addMulti"
        />
        <CreatePromptSubmit
          v-model:prompt="prompt"
          :cost="quotedCost"
          :loading="loading"
          :estimate-loading="estimateLoading"
          :estimate-error="estimateError"
          :preparation-hint="preparationHint"
          :submit-hint="submitHint"
          :submission-error="recoveryError || submissionError"
          :draft-notice="draftFiles.notice.value"
          :draft-error="!!draftFiles.error.value"
          :draft-conflict="draftConflict"
          :pending="pendingCreation"
          :disabled="!canSubmit"
          :unavailable="generationUnavailable"
          :can-estimate="canEstimate"
          @submit="submit"
          @retry-estimate="refreshEstimate"
          @recover="recoverSubmission"
          @retry-draft="draftFiles.retry"
          @reload-draft="reloadDraft"
        >
          <template #tools>
            <CreateComposerTools
              :pref-open="prefOpen"
              @upload="openMaterialPicker"
              @mention="openMaterialPicker"
              @toggle-pref="prefOpen = !prefOpen"
            />
          </template>
          <div v-show="prefOpen" id="studio-pref-panel">
            <CreateSettingsPills
              :ratio="ratio"
              :duration-sec="durationSec"
              :resolution="resolution"
              :duration-options="durationOptions"
              :resolution-options="creationOptions.resolutions"
              :aspect-ratio-options="creationOptions.aspectRatios"
              :carriers="visibleCarriers"
              :models="visibleModels"
              :carrier-id="selectedCarrierId"
              :model-id="selectedModelId"
              :supports-generated-audio="creationOptions.supportsGeneratedAudio"
              :supports-reference-audio="!director.context.value"
              :audio-mode="audioMode"
              :reference-audio-name="referenceAudio?.fileName"
              @update:ratio="ratio = $event"
              @update:duration-sec="durationSec = $event"
              @update:resolution="resolution = $event"
              @update:carrier-id="selectedCarrierId = $event"
              @update:model-id="selectedModelId = $event"
              @update:audio-mode="audioMode = $event"
              @reference-audio-upload="selectReferenceAudio"
              @clear-reference-audio="clearReferenceAudio"
            />
          </div>
        </CreatePromptSubmit>
      </fieldset>

      <nav class="s2v-studio-shortcuts" aria-label="快速切换创作方式">
        <button
          v-for="mode in creationModes"
          :key="mode.inputType"
          type="button"
          class="s2v-studio-shortcut"
          :aria-pressed="workflowInputType === mode.inputType"
          :disabled="loading || director.saving.value"
          @click="workflowInputType = mode.inputType"
        >
          <span class="s2v-studio-shortcut-ic" aria-hidden="true">
            <component :is="modeShortcutIcons[mode.inputType]" class="h-5 w-5" />
          </span>
          {{ mode.name }}
        </button>
        <RouterLink class="s2v-studio-shortcut" to="/guides/coast-letter">
          <span class="s2v-studio-shortcut-ic" aria-hidden="true">
            <BookOpen class="h-5 w-5" />
          </span>
          镜头教程
        </RouterLink>
      </nav>

    </div>

    <AssetPickDialog
      v-model:open="assetDialogOpen"
      :assets="director.context.value ? director.referenceAssets.value : undefined"
      @pick="confirmAssetPick"
      @upload="confirmLocalUpload"
    />
  </section>
</template>

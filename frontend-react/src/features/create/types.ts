import type { RoleBindingDraft } from '@/lib/role-bindings'

export type InputType = 'text' | 'first_last' | 'multi_image' | 'unsupported'
export type Catalog = {
  modes: Array<{
    id: string
    inputType: InputType
    name: string
    description: string
    enabled: boolean
  }>
  carriers: Array<{ id: string; name: string }>
  models: Array<{
    id: string
    carrierId: string
    name: string
    description: string
    inputTypes: string[]
  }>
}
export type Options = {
  durations: number[]
  resolutions: string[]
  aspectRatios: string[]
  supportsGeneratedAudio: boolean
  minImages: number
  maxImages: number
  maxReferenceAudios: number
  defaultDuration: number
  defaultResolution: string
}
export type Estimate = {
  available: boolean
  selection: {
    carrier: { id: string; name: string }
    model: { id: string; name: string }
  }
  billing: { estimatedTotal: number; pricePerSecond: number; currency: string }
}
export type Source = { type: 'upload' | 'asset'; id: string }
export type AssetSource = { type: 'asset'; id: string; name: string; url: string; projectId?: string; sourceTask?: string }
export type UploadedSource = { type: 'upload'; id: string; name: string; url: string }
export type DraftImage = File | AssetSource | UploadedSource | null
export type RoleUpload = { key: string; audio: boolean; source: UploadedSource }
export type TaskPayload = {
  // Historical pending requests have no amount; replay them unchanged to reconcile.
  expectedTotal?: number
  projectId?: string
  canvasContext?: { projectId: string; nodeId: string; sourceNodeId?: string; groupId?: string }
  modeId: string
  modelId?: string
  durationSec: number
  resolution: string
  aspectRatio: string
  generateAudio: boolean
  title: string
  prompt: string
  sourceMeta?: {
    first?: Source
    last?: Source
    refs?: Source[]
    audio?: Source
    audios?: Source[]
  }
}
export type Draft = {
  projectId?: string
  roleBindings?: RoleBindingDraft
  roleUploads?: RoleUpload[]
  canvasContext?: { projectId: string; nodeId: string; sourceNodeId?: string; groupId?: string }
  modeId: string
  modelId: string
  prompt: string
  duration: number
  resolution: string
  ratio: string
  generateAudio: boolean
  images: DraftImage[]
  audios: DraftImage[]
}
export const emptyDraft: Draft = {
  modeId: '',
  modelId: '',
  prompt: '',
  duration: 0,
  resolution: '',
  ratio: '',
  generateAudio: false,
  images: [],
  audios: [],
}

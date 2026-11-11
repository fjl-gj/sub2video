import type { Source } from '@/features/create/types'

export type ImageReference = Source
export type ImageModel = {
  id: string
  name: string
  sizes: string[]
  qualities: string[]
  supportsReference: boolean
  prices: Array<{ size: string; quality: string; pricePerImage: number }>
}
export type ImageCatalog = { available: boolean; reason?: string; pricingRevision: string; models: ImageModel[]; maxCount: number; maxReferences: number }
export type ImageDraft = { prompt: string; modelId: string; size: string; quality: string; sourceMeta?: { refs: ImageReference[] } }
export type CanvasItem = { id: string; type: 'image' | 'video' | 'text'; x: number; y: number; width: number; height: number; assetId?: string; assetProjectId?: string; taskId?: string; clientRequestId?: string; text?: string }
export type CanvasDocument = { projectId: string; revision: number; nodes: CanvasItem[]; viewport: { x: number; y: number; zoom: number }; draft?: ImageDraft }
export type ImageTask = {
  id: string; kind: 'image'; title: string; prompt: string; status: string; progress: number; cost: number; projectId?: string; failureReason?: string; deliveryStatus?: string
  imageParams: { modelId: string; modelCode?: string; size: string; quality: string; count: number; sourceMeta?: { refs: ImageReference[] } }
  results?: Array<{ id: string; url: string; downloadUrl: string; mimeType: string; width: number; height: number }>
}
export type ImageEstimate = { available: boolean; pricingRevision: string; billing: { basis: 'image'; pricePerImage: number; estimatedTotal: number; currency: string }; selection: { modelId: string; size: string; quality: string; count: number } }
export type ImageTaskRequest = { projectId: string; modelId: string; prompt: string; title: string; size: string; quality: string; count: 1; sourceMeta?: { refs: ImageReference[] }; clientRequestId: string; pricingRevision: string }
export type ImagePending = { request: ImageTaskRequest; nodeId: string }
export const emptyImageDraft: ImageDraft = { prompt: '', modelId: '', size: '', quality: '' }

export function isImageTaskPending(task?: ImageTask) {
  return !!task && (['排队中', '生成中', '核对中'].includes(task.status) || task.deliveryStatus === 'pending_storage')
}

export function resultPath(task?: ImageTask) {
  return task?.results?.[0]?.url || ''
}

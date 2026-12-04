export type AdminPage<T> = {
  items: T[] | null
  total: number
  page: number
  pageSize: number
}

export type AdminSupplier = {
  id: string
  code: string
  name: string
  baseUrl: string
  enabled: boolean
  hasToken: boolean
  status?: string
  updatedAt?: string
}

export type AdminCustomer = {
  id: string
  email: string
  displayName: string
  role: string
  status: string
  balance: number
  taskCount: number
  createdAt: string
}

export type AdminTask = {
  reviewRequired?: boolean
  kind?: 'video' | 'image'
  imageParams?: { modelId: string; modelCode: string; size: string; quality: string; count: number }
  results?: { id: string; url: string; downloadUrl?: string; mimeType: string; width?: number; height?: number }[]
  id: string
  title: string
  mode: string
  status: string
  progress: number
  resolution: string
  durationSec: number
  cost: number
  user: string
  userEmail: string
  provider: string
  upstreamTaskId: string
  upstreamStatus: string
  failReason: string
  time: string
}

export type ImagePrice = { size: string; quality: string; pricePerImage: number }
export type ImageModelSettings = {
  id: string
  name: string
  enabled: boolean
  sizes: string[]
  qualities: string[]
  supportsReference: boolean
  prices: ImagePrice[]
}
export type ImageSettings = {
  revision: number
  enabled: boolean
  baseUrl: string
  apiKeyConfigured: boolean
  models: ImageModelSettings[]
}

export type AdminTaskDetail = AdminTask & {
  providerRequestId?: string
  submitUncertain?: boolean
  supplierCode: string
  pricePerSec: number
  costPerSec: number
  createdAt: string
  updatedAt: string
  upstreamWorkflowId?: string
  executionType?: string
  executionSnapshot?: { name?: string; workflowCode?: string; apiModelCode?: string }
  costSnapshot?: { estimatedTotal?: number; costPerSecond?: number; currency?: string; version?: string }
  retailSnapshot?: { total?: number; pricePerSecond?: number; version?: string }
  pollAttempts?: number
  nextPollAt?: string | null
  executionDeadline?: string | null
  providerEvents?: AdminProviderEvent[]
  recoveryActions?: Array<'continue' | 'retry_delivery' | 'refund_accepted'>
  recoveryVersion?: string
  refundAmount?: number
  orderStatus?: string
}

export type AdminProviderEvent = {
  eventType: string
  providerRequestId: string
  upstreamStatus: string
  elapsedMs: number
  createdAt: string
  detail?: { reason?: string; evidence?: string; action?: string; progress?: number }
}

export type AdminTransaction = {
  id: string
  type: string
  typeCode: string
  amount: number
  balanceAfter: number
  description: string
  refType: string
  refId: string
  taskId: string
  createdAt: string
}

export type AdminTransactions = AdminPage<AdminTransaction> & { customerId: string; balance: number }

export type AdminRedeemCode = {
  id: string
  maskedCode: string
  label: string
  amount: number
  maxUses: number | null
  usedCount: number
  status: 'active' | 'revoked' | 'expired' | 'exhausted'
  createdAt: string
  expiresAt: string | null
  revokedAt: string | null
}

export type AdminRedeemUse = {
  id: string
  userId: string
  email: string
  displayName: string
  amount: number
  createdAt: string
}

export type AdminCarrier = { id: string; code: string; name: string; description?: string; enabled: boolean }
export type AdminModel = { id: string; carrierId: string; code: string; name: string; description?: string; enabled: boolean }
export type AdminMode = { id: string; code: string; name: string; description: string; status: 'published' | 'disabled'; sortOrder: number }
export type AdminPolicy = { modelId: string; modelName: string; workflowId: string; workflowName: string; enabled: boolean; recommendationRank: number; displayBadge: string; defaultDuration: number; defaultResolution: string; preferredExecutionId?: string | null; revision?: number }
export type AdminOffering = {
  id: string; executionId?: string; supplierId: string; supplierName: string; modelId: string; modelName: string; carrierName: string; modeId: string; modeName: string; name: string
  executionType: 'workflow' | 'api'; apiModelCode: string; apiVersion: string; workflowCode: string; upstreamWorkflowId: string; adapterCode: string
  enabled: boolean; healthStatus: string; quotaStatus?: string; priority: number; minDurationSec: number; maxDurationSec: number; resolutions: string[]; aspectRatios: string[]; minImages: number; maxImages: number; supportsGeneratedAudio: boolean
}
export type AdminCost = { id: string; offeringId?: string; executionId?: string; resolution: string; generateAudio: boolean; peakPerSecond: number; offpeakPerSecond: number; currency: string; version?: string; status: string }
export type AdminPrice = { id: string; modeId: string; modeName: string; resolution: string; generateAudio: boolean; name: string; pricePerSecond: number; version?: string; status: string }
export type AdminVideoPricing = { revision: number; enabled: boolean; defaultMultiplier: number; modelOverrides: { modelId: string; multiplier: number }[] }
export type StorageSettings = {
  storageProvider: string; cosSecretId: string; cosSecretIdConfigured?: boolean; cosBucket: string; cosRegion: string; cosUseIntranet: boolean; cosSecretKeyConfigured: boolean
  minioEndpoint: string; minioAccessKey: string; minioAccessKeyConfigured?: boolean; minioBucket: string; minioUseSsl: boolean; minioPublicBase: string; minioSecretKeyConfigured: boolean
  inputRetentionDays: string; resultRetentionDays: string; storageQuotaGb: string
}

export type InvitationPolicy = {
  required: boolean
  userInvitesEnabled: boolean
  userInviteLimit: number
  userInviteCredit: number
  userInviteDays: number
}

export type Invitation = {
  id: string
  maskedCode: string
  label: string
  boundEmail?: string
  maxUses: number
  usedCount: number
  credit: number
  issuedCredit: number
  effectiveCredit: number
  expiresAt: string
  revokedAt?: string
  source: 'admin' | 'user'
  createdAt: string
  ownerId: string
  ownerName: string
  status: 'active' | 'expired' | 'revoked' | 'exhausted'
}

export type InvitationQuota = { limit: number; used: number; reserved: number; availableToIssue: number }
export type InvitationList = {
  items: Invitation[]
  total: number
  page: number
  pageSize: number
  policy: InvitationPolicy
  quota?: InvitationQuota
}
export type IssuedInvitation = { invitation: Invitation; code: string }
export type InvitationUse = { userId: string; displayName: string; email?: string; maskedEmail: string; credit: number; createdAt: string }
export type InvitationUses = { items: InvitationUse[]; total: number; page: number; pageSize: number }

export function invitationLink(code: string, origin: string) {
  const url = new URL('/auth/register', origin)
  url.hash = new URLSearchParams({ invite: code }).toString()
  return url.toString()
}

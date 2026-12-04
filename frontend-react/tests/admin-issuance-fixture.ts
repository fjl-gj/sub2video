import type { Page, Route } from '@playwright/test'

export type IssueTerms = { amount: number; maxUses: number; label: string; expiresAt: string }
type Receipt = IssueTerms & { requestId: string; recordId: string; maskedCode: string; createdAt: string }
type Resolution = 'pending' | 'confirmed' | 'cancelled'
type IssueWrite = IssueTerms & { requestId: string; expectedRevision: string }
export const issueCreatedAt = '2026-12-01T02:00:00Z'
export const issueRawCode = 'FIXTURE-ONLY-NOT-REDEEMABLE'

// Deterministic transport double. Real revision/cancellation atomicity is tested
// separately against PostgreSQL; these tests assert the UI's exact requests.
export function issuanceServer() {
  const history = new Map<string, { receipt: Receipt | null; resolution: Resolution }>()
  const server = {
    revision: 0, pending: null as Receipt | null,
    writes: [] as IssueWrite[], resolutions: [] as { requestId: string; expectedRevision: string; action: string }[], reads: [] as string[],
    issueMode: 'success' as 'success' | 'lost' | 'malformed' | 'repeat',
    issueStatus: 0, readFailure: 0, malformedRead: false, resolveFailure: 0, malformedResolve: false, loseResolve: false,
    beforeIssue: null as Promise<void> | null,
    state(requestId?: string) {
      const found = requestId ? history.get(requestId) : undefined
      return { revision: String(server.revision), pending: server.pending, request: found?.receipt || null, resolution: found?.resolution || null }
    },
    seed(requestId = 'previous-issue', terms: IssueTerms = { amount: 1, maxUses: 1, label: '网络核对测试', expiresAt: '2027-01-01T02:00:00Z' }) {
      const receipt: Receipt = { ...terms, requestId, recordId: '27', maskedCode: '****-ABCD', createdAt: issueCreatedAt }
      server.pending = receipt; server.revision += 1; history.set(requestId, { receipt, resolution: 'pending' })
      return receipt
    },
    async attach(page: Page) {
      await page.route('**/api/v1/admin/redeem-codes', async route => {
        if (route.request().method() !== 'POST') return route.fallback()
        const body = route.request().postDataJSON() as IssueWrite
        server.writes.push(body)
        if (server.beforeIssue) await server.beforeIssue
        if (server.issueStatus) return route.fulfill({ status: server.issueStatus, json: { message: '测试回执' } })
        if (server.issueMode === 'malformed') return route.fulfill({ json: {} })
        if (body.expectedRevision !== String(server.revision) || history.get(body.requestId)?.resolution === 'cancelled' || server.pending) return conflict(route)
        const receipt = server.seed(body.requestId, { amount: body.amount, maxUses: body.maxUses, label: body.label, expiresAt: body.expiresAt })
        if (server.issueMode === 'lost') return route.abort('failed')
        return route.fulfill({ status: server.issueMode === 'repeat' ? 200 : 201, json: { ...receipt, alreadyIssued: server.issueMode === 'repeat', ...(server.issueMode === 'repeat' ? {} : { code: issueRawCode }), resolution: 'pending', state: server.state(body.requestId) } })
      })
      await page.route('**/api/v1/admin/redeem-code-issuance**', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (request.method() === 'GET') {
          const requestId = url.searchParams.get('requestId') || ''
          server.reads.push(requestId)
          if (server.readFailure) return route.fulfill({ status: server.readFailure, json: { message: '发放记录暂不可读' } })
          return route.fulfill({ json: server.malformedRead ? {} : server.state(requestId) })
        }
        const requestId = decodeURIComponent(url.pathname.split('/').at(-2) || '')
        const body = request.postDataJSON() as { expectedRevision: string; action: string }
        server.resolutions.push({ requestId, ...body })
        if (server.resolveFailure) return route.fulfill({ status: server.resolveFailure, json: { message: '处理结果暂未确认' } })
        if (server.malformedResolve) return route.fulfill({ json: {} })
        if (body.expectedRevision !== String(server.revision)) return conflict(route)
        const found = history.get(requestId)
        const resolution = body.action === 'confirm' ? 'confirmed' : 'cancelled'
        history.set(requestId, { receipt: found?.receipt || null, resolution })
        if (server.pending?.requestId === requestId) server.pending = null
        server.revision += 1
        if (server.loseResolve) return route.abort('failed')
        return route.fulfill({ json: { state: server.state(requestId), resolution, alreadyResolved: false } })
      })
    },
  }
  return server
}
function conflict(route: Route) { return route.fulfill({ status: 409, json: { message: '发放状态已变化，请重新读取并核对本次发放' } }) }

export async function pendingRecords(page: Page) {
  return page.evaluate(() => new Promise<unknown[]>((resolve, reject) => {
    const open = indexedDB.open('s2v-admin-redeem-issue-guard', 1)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const request = db.transaction('pending').objectStore('pending').getAll()
      request.onsuccess = () => { db.close(); resolve(request.result) }
      request.onerror = () => { db.close(); reject(request.error) }
    }
  }))
}

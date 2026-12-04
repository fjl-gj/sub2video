import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import axios, { type AxiosRequestConfig } from 'axios'
import { useQueryClient } from '@tanstack/react-query'
import { Copy, RefreshCw, TicketPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { api, errorMessage } from '@/lib/api'
import { getAuthSession, type AuthSession } from '@/lib/auth-session'
import { Check, Field, SaveFooter } from './form-controls'
import { formatDate, formatMoney } from './admin-components'
import { clearPendingIssue, readPendingIssue, replacePendingIssue, reservePendingIssue, type IssueTerms, type PendingIssue } from './redeem-issue-pending'

type Receipt = IssueTerms & { requestId: string; recordId: string; maskedCode: string; createdAt: string }
type Resolution = 'pending' | 'confirmed' | 'cancelled' | null
type IssuanceState = { revision: string; pending: Receipt | null; request: Receipt | null; resolution: Resolution }
type IssueResult = Receipt & { code?: string; alreadyIssued: boolean; resolution: Resolution; state: IssuanceState }
type ResolveResult = { state: IssuanceState; alreadyResolved: boolean; resolution: 'confirmed' | 'cancelled' }
const receiptError = '发放回执不完整，请重新读取本次发放结果。'

function sessionConfig(session: AuthSession): AxiosRequestConfig & { _authSession: AuthSession } {
  if (getAuthSession().id !== session.id) throw new Error('登录账号已变化，请重新打开页面。')
  return { _authSession: session }
}
function isReceipt(value: unknown): value is Receipt {
  if (!value || typeof value !== 'object') return false
  const row = value as Receipt
  return typeof row.requestId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(row.requestId)
    && typeof row.recordId === 'string' && !!row.recordId && typeof row.maskedCode === 'string' && !!row.maskedCode
    && typeof row.amount === 'number' && Number.isFinite(row.amount) && row.amount > 0
    && Number.isInteger(row.maxUses) && row.maxUses > 0 && typeof row.label === 'string'
    && typeof row.expiresAt === 'string' && Number.isFinite(Date.parse(row.expiresAt))
    && typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt))
}
function checkedState(value: unknown, requestId?: string): IssuanceState {
  if (!value || typeof value !== 'object') throw new Error(receiptError)
  const state = value as IssuanceState
  if (typeof state.revision !== 'string' || !state.revision
    || !(state.pending === null || isReceipt(state.pending)) || !(state.request === null || isReceipt(state.request))
    || ![null, 'pending', 'confirmed', 'cancelled'].includes(state.resolution)
    || (state.request && state.request.requestId !== requestId)
    || (state.resolution === 'pending' && (!state.request || state.pending?.requestId !== requestId))
    || (state.resolution === 'confirmed' && !state.request)
    || (state.resolution === null && state.request !== null)
    || ((state.resolution === 'confirmed' || state.resolution === 'cancelled') && state.pending?.requestId === requestId)) throw new Error(receiptError)
  return state
}
function attemptFrom(receipt: Receipt): PendingIssue {
  return { id: receipt.requestId, startedAt: receipt.createdAt, terms: { amount: receipt.amount, maxUses: receipt.maxUses, expiresAt: receipt.expiresAt, label: receipt.label } }
}
async function fetchState(session: AuthSession, requestId?: string) {
  const response = await api.get<unknown>('/admin/redeem-code-issuance', { requestId }, sessionConfig(session))
  sessionConfig(session)
  return checkedState(response, requestId)
}
async function readIssuance(session: AuthSession, visibleAttempt?: PendingIssue | null) {
  let local = await readPendingIssue(session.id)
  sessionConfig(session)
  let attempt = local || visibleAttempt || null
  let state = await fetchState(session, attempt?.id)
  if (attempt && state.pending && state.pending.requestId !== attempt.id && state.resolution === null) {
    // Another device won this revision. The server rejects the old request
    // permanently; atomically transfer the guard to the actual pending issue.
    const replacement = attemptFrom(state.pending)
    if (local) { await replacePendingIssue(session.id, local.id, replacement); sessionConfig(session); local = replacement }
    attempt = replacement
    state = await fetchState(session, attempt.id)
  }
  if (!attempt && state.pending) {
    attempt = attemptFrom(state.pending)
    state = await fetchState(session, attempt.id)
  }
  const resolved = state.resolution === 'confirmed' || state.resolution === 'cancelled'
  if (attempt && resolved) {
    if (local) { await clearPendingIssue(session.id, local.id); sessionConfig(session) }
    attempt = state.pending ? attemptFrom(state.pending) : null
  }
  // A different pending issue may have appeared while the original was resolved.
  // Keep it blocked until its own exact receipt has been read.
  return { state, attempt, ready: !attempt || state.request?.requestId === attempt.id || (!resolved && state.resolution === null), resolved }
}
function defaultExpiry() {
  const next = new Date(Date.now() + 7 * 86400000)
  return new Date(next.getTime() - next.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function IssueCodeButton() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return <><Button variant="outline" onClick={() => setOpen(true)}><TicketPlus />发放兑换码</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
      <DialogContent className="admin-dialog admin-operations-dialog">
        <DialogHeader><DialogTitle>发放钱包兑换码</DialogTitle><DialogDescription>凭码兑换余额，发放时不直接改变钱包。</DialogDescription></DialogHeader>
        <div className="admin-operations-body">{open && <IssueCodeForm onBusyChange={setBusy} onClose={() => setOpen(false)} />}</div>
      </DialogContent>
    </Dialog>
  </>
}

function IssueCodeForm({ onBusyChange, onClose }: { onBusyChange: (busy: boolean) => void; onClose: () => void }) {
  const queryClient = useQueryClient()
  const session = useRef(getAuthSession()).current
  const mounted = useRef(true)
  const working = useRef(false)
  const [state, setState] = useState<IssuanceState | null>(null)
  const [pending, setPending] = useState<PendingIssue | null>(null)
  const [busy, setBusy] = useState(false)
  const [needsRead, setNeedsRead] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [issued, setIssued] = useState<(Receipt & { code: string }) | null>(null)
  const [stopping, setStopping] = useState(false)
  const [stopConfirmed, setStopConfirmed] = useState(false)
  const [amount, setAmount] = useState('1.00')
  const [maxUses, setMaxUses] = useState('1')
  const [expiresAt, setExpiresAt] = useState(defaultExpiry)
  const [label, setLabel] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const current = useCallback(() => mounted.current && getAuthSession().id === session.id, [session])
  const setWorking = useCallback((value: boolean) => { working.current = value; setBusy(value); onBusyChange(value) }, [onBusyChange])
  const refresh = useCallback(async (attempt?: PendingIssue | null) => {
    if (working.current || !current()) return
    setWorking(true); setNeedsRead(true); setError(''); setStopConfirmed(false)
    try {
      const next = await readIssuance(session, attempt)
      if (!current()) return
      setState(next.state); setPending(next.attempt); setNeedsRead(!next.ready)
      if (next.resolved) {
        setIssued(null); setStopping(false); setConfirmed(false)
        setNotice(next.state.resolution === 'cancelled' ? '本次发放已停止。已发生的兑换和余额保持不变。' : '本次发放已确认保存。')
      }
    } catch (failure) { if (current()) setError(errorMessage(failure)) }
    finally { if (current()) setWorking(false) }
  }, [current, session, setWorking])
  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => { mounted.current = false }
  }, [refresh])
  const expiry = new Date(expiresAt).getTime()
  const valid = confirmed && Number(amount) >= 0.01 && Number(amount) <= 10000 && /^\d+(\.\d{1,2})?$/.test(amount) && Number.isInteger(Number(maxUses)) && Number(maxUses) >= 1 && Number(maxUses) <= 100 && expiry > Date.now() && expiry <= Date.now() + 90 * 86400000
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || !state || needsRead || pending || working.current || !current()) return
    setWorking(true); setError(''); setNotice('')
    let attempt: PendingIssue | null = null
    let sent = false
    try {
      const terms: IssueTerms = { amount: Number(amount), maxUses: Number(maxUses), expiresAt: new Date(expiresAt).toISOString(), label: label.trim() }
      attempt = { id: Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('-'), startedAt: new Date().toISOString(), terms }
      const reserved = await reservePendingIssue(session.id, attempt)
      if (!current()) return
      if (!reserved || reserved.id !== attempt.id) {
        setPending(reserved); setNeedsRead(true)
        throw new Error('还有一笔发放尚未确认，请重新读取后处理。')
      }
      setPending(attempt)
      // The captured session also fences the interceptor, after the awaited IDB
      // transaction. Old forms must never borrow a newly signed-in account.
      const config = sessionConfig(session)
      sent = true
      const result = await api.post<IssueResult>('/admin/redeem-codes', { ...terms, requestId: attempt.id, expectedRevision: state.revision }, config)
      if (!current()) return
      const next = checkedState(result.state, attempt.id)
      if (!isReceipt(result) || result.requestId !== attempt.id || typeof result.alreadyIssued !== 'boolean'
        || result.amount !== terms.amount || result.maxUses !== terms.maxUses || result.label !== terms.label
        || Date.parse(result.expiresAt) !== Date.parse(terms.expiresAt) || result.resolution !== next.resolution
        || (next.resolution !== 'pending' && next.resolution !== 'confirmed')
        || next.request?.recordId !== result.recordId) throw new Error(receiptError)
      setState(next); setNeedsRead(false)
      if (!result.alreadyIssued && typeof result.code === 'string' && result.code && next.resolution === 'pending') setIssued({ ...result, code: result.code })
      else { setNeedsRead(true); setError('完整兑换码无法再次显示，请重新读取后停止本次发放。') }
      void queryClient.invalidateQueries({ queryKey: ['admin', 'redeem-codes'] })
    } catch (failure) {
      if (!current()) return
      setError(errorMessage(failure)); setNeedsRead(true)
      // Only an explicit input/permission rejection proves no issue was made.
      // 409, transport errors, and malformed receipts retain the exact attempt.
      if (sent && attempt && axios.isAxiosError(failure) && [400, 403].includes(failure.response?.status || 0)) {
        try {
          await clearPendingIssue(session.id, attempt.id)
          if (!current()) return
          setPending(null); setNeedsRead(false)
        } catch (storageFailure) { if (current()) setError(errorMessage(storageFailure)) }
      }
    } finally { if (current()) setWorking(false) }
  }
  async function resolve(action: 'confirm' | 'cancel') {
    if (!pending || !state || needsRead || working.current || !current() || (action === 'cancel' && !stopConfirmed)) return
    if (action === 'confirm' && !issued) return
    setWorking(true); setError('')
    try {
      const result = await api.post<ResolveResult>(`/admin/redeem-code-issuance/${encodeURIComponent(pending.id)}/resolve`, { expectedRevision: state.revision, action }, sessionConfig(session))
      if (!current()) return
      const next = checkedState(result.state, pending.id)
      if (!['confirmed', 'cancelled'].includes(result.resolution) || result.resolution !== next.resolution || typeof result.alreadyResolved !== 'boolean') throw new Error(receiptError)
      await clearPendingIssue(session.id, pending.id)
      if (!current()) return
      setState(next); setPending(next.pending ? attemptFrom(next.pending) : null); setNeedsRead(!!next.pending)
      setIssued(null); setStopping(false); setStopConfirmed(false); setConfirmed(false)
      setNotice(result.resolution === 'cancelled' ? '本次发放已停止。已发生的兑换和余额保持不变。' : '本次发放已确认保存。')
      void queryClient.invalidateQueries({ queryKey: ['admin', 'redeem-codes'] })
      if (action === 'confirm' && result.resolution === 'confirmed' && !next.pending) onClose()
    } catch (failure) { if (current()) { setError(errorMessage(failure)); setNeedsRead(true); setStopConfirmed(false) } }
    finally { if (current()) setWorking(false) }
  }
  async function copy() {
    input.current?.select()
    try { if (!navigator.clipboard) throw new Error(); await navigator.clipboard.writeText(issued?.code ?? ''); if (current()) toast.success('兑换码已复制') }
    catch { if (current()) toast.message('已选中兑换码，请手动复制。') }
  }
  if (!state && busy) return <p role="status">正在读取发码核对记录…</p>
  if (!state) return <div className="admin-form">{error && <p role="alert" className="admin-form-error">{error}</p>}<Button variant="outline" disabled={busy} onClick={() => { void refresh(pending) }}>重新读取核对记录</Button></div>
  if (pending) {
    const receipt = state.request?.requestId === pending.id ? state.request : null
    const terms = receipt || pending.terms
    const showCode = issued && !stopping
    return <div className="admin-form">
      {showCode ? <>
        <p className="admin-notice">完整兑换码仅在这次发行结果中显示。请保存后点击“已保存，关闭”。关闭后无法再次查看完整码。</p>
        <Input ref={input} aria-label="新发放的兑换码" className="admin-code" value={issued.code} readOnly onFocus={event => event.target.select()} />
      </> : <Alert><AlertTitle>发放结果待核对</AlertTitle><AlertDescription><p>请读取这笔发放的最新结果。无法取得完整兑换码时，停止本次发放后再发新码。</p><p>停止会阻止尚未完成的发放；如已发行，将停用该码的后续兑换。已经兑换的余额保留。关闭页面或重新登录不会解除核对要求。</p></AlertDescription></Alert>}
      <dl className="grid grid-cols-2 gap-4">
        {receipt && <div className="col-span-2"><dt className="admin-hint">兑换码</dt><dd>{receipt.maskedCode}</dd></div>}
        <div className="col-span-2"><dt className="admin-hint">发起时间</dt><dd>{formatDate(receipt?.createdAt || pending.startedAt || undefined)}</dd></div>
        {terms && <><div><dt className="admin-hint">每次兑换金额</dt><dd>{formatMoney(terms.amount)}</dd></div><div><dt className="admin-hint">最多可用次数</dt><dd>{terms.maxUses} 次</dd></div><div className="col-span-2"><dt className="admin-hint">到期时间</dt><dd>{formatDate(terms.expiresAt)}</dd></div><div className="col-span-2"><dt className="admin-hint">用途备注</dt><dd>{terms.label || '未填写'}</dd></div></>}
      </dl>
      {!receipt && !needsRead && <p className="admin-notice">暂未查到发行记录，原请求可能仍在处理中。请停止本次发放后再操作。</p>}
      {error && <p role="alert" className="admin-form-error">{error}</p>}
      {(needsRead || !showCode) && <Button variant="outline" disabled={busy} onClick={() => { void refresh(pending) }}><RefreshCw />{busy ? '正在读取…' : '重新读取本次发放'}</Button>}
      {showCode ? <>
        <div className="admin-form-footer"><Button variant="outline" disabled={busy} onClick={() => { void copy() }}><Copy />复制兑换码</Button><Button disabled={busy || needsRead} onClick={() => { void resolve('confirm') }}>{busy ? '正在确认…' : '已保存，关闭'}</Button></div>
        <Button variant="ghost" disabled={busy} onClick={() => { setStopping(true); setStopConfirmed(false) }}>无法保存，停止本次发放</Button>
      </> : <>
        <Check label="我已确认停止本次发放；如已发行，将停用该码的后续兑换" checked={stopConfirmed} disabled={busy || needsRead} onChange={setStopConfirmed} />
        <div className="admin-form-footer"><Button variant="outline" disabled={busy} onClick={onClose}>稍后核对</Button><Button disabled={busy || needsRead || !stopConfirmed} onClick={() => { void resolve('cancel') }}>{busy ? '正在处理…' : '停止本次发放'}</Button></div>
      </>}
    </div>
  }
  return <form className="admin-form" onSubmit={event => { void submit(event) }}>
    {notice && <p role="status" className="admin-notice">{notice}</p>}
    <div className="admin-form-grid">
      <Field label="每次兑换金额（元）" htmlFor="code-amount"><Input id="code-amount" type="number" min="0.01" max="10000" step="0.01" required value={amount} onChange={event => setAmount(event.target.value)} /></Field>
      <Field label="最大使用次数" htmlFor="code-uses"><Input id="code-uses" type="number" min="1" max="100" step="1" required value={maxUses} onChange={event => setMaxUses(event.target.value)} /></Field>
      <Field label="到期时间" htmlFor="code-expiry" full hint="须为未来时间，最晚 90 天。"><Input id="code-expiry" type="datetime-local" required value={expiresAt} onChange={event => setExpiresAt(event.target.value)} /></Field>
      <Field label="用途备注" htmlFor="code-label" full><Input id="code-label" maxLength={100} value={label} onChange={event => setLabel(event.target.value)} /></Field>
    </div>
    <p className="admin-notice">兑换码不绑定客户。每次兑换按填写的金额入账，任何持有码的人都可能使用；发放本身不会扣款或增加客户余额。</p>
    <Check label="我已确认兑换金额、使用次数与转交对象" checked={confirmed} onChange={setConfirmed} />
    {needsRead && <Button type="button" variant="outline" disabled={busy} onClick={() => { void refresh() }}>重新读取核对记录</Button>}
    <SaveFooter busy={busy} error={error} onCancel={onClose} disabled={!valid || needsRead} label="确认发放兑换码" busyLabel="正在发放…" />
  </form>
}

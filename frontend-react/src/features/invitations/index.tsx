import { useEffect, useRef, useState, type FormEvent } from 'react'
import axios from 'axios'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Copy, Loader2, RefreshCw, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { getAuthSession } from '@/lib/auth-session'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { invitationLink, type Invitation, type InvitationList, type InvitationPolicy, type InvitationUses, type IssuedInvitation } from './contracts'
import './invitations.css'

const pageSize = 10
const money = (value: number) => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(value)
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false })
const statusLabels = { active: '可使用', expired: '已到期', revoked: '已停用', exhausted: '已用完' }
type View = 'list' | 'create' | 'created' | 'uses'

function localDeadline(days: number) {
  const value = new Date()
  value.setDate(value.getDate() + days)
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function AdminInvitations() { return <Invitations admin /> }
export function ClientInvitations() { return <Invitations admin={false} /> }

function Invitations({ admin }: { admin: boolean }) {
  const client = useQueryClient()
  const sessionId = getAuthSession().id
  const prefix = admin ? '/admin' : '/client'
  const title = admin ? '邀请管理' : '邀请好友'
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>('list')
  const [tab, setTab] = useState('invitations')
  const [page, setPage] = useState(1)
  const [usesPage, setUsesPage] = useState(1)
  const [selected, setSelected] = useState<Invitation | null>(null)
  const [issued, setIssued] = useState<IssuedInvitation | null>(null)
  const [recorded, setRecorded] = useState(false)
  const [creationConfirmed, setCreationConfirmed] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [confirmRevoke, setConfirmRevoke] = useState<Invitation | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [checkingList, setCheckingList] = useState(false)
  const mounted = useRef(true)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const current = () => mounted.current && getAuthSession().id === sessionId
  const list = useQuery({
    queryKey: ['invitations', prefix, sessionId, page],
    queryFn: () => api.get<InvitationList>(`${prefix}/invitations`, { page, pageSize }),
    enabled: open,
  })
  const settings = useQuery({
    queryKey: ['invitation-settings', sessionId],
    queryFn: () => api.get<InvitationPolicy>('/admin/invitation-settings'),
    enabled: open && admin && tab === 'settings',
  })
  const uses = useQuery({
    queryKey: ['invitation-uses', prefix, sessionId, selected?.id, usesPage],
    queryFn: () => api.get<InvitationUses>(`${prefix}/invitations/${encodeURIComponent(selected!.id)}/uses`, { page: usesPage, pageSize }),
    enabled: open && view === 'uses' && !!selected,
  })
  const canIssue = !uncertain && !checkingList && !list.isFetching && !!list.data && (admin || list.data.policy.userInvitesEnabled && (list.data.quota?.availableToIssue || 0) > 0)

  function finishClose() {
    setOpen(false); setIssued(null); setRecorded(false); setConfirmClose(false); setView('list'); setSelected(null); setError('')
  }
  function changeOpen(next: boolean) {
    if (busy) return
    if (!next) {
      if (issued && !recorded) { setConfirmClose(true); return }
      finishClose(); return
    }
    setOpen(true); setTab('invitations'); setView('list'); setPage(1); setError('')
  }
  function showList() {
    setView('list'); setSelected(null); setIssued(null)
    if (!uncertain) setError('')
    void readList()
  }
  async function readList() {
    if (checkingList) return
    setCheckingList(true)
    setPage(1)
    try {
      await client.fetchQuery({
        queryKey: ['invitations', prefix, sessionId, 1],
        queryFn: () => api.get<InvitationList>(`${prefix}/invitations`, { page: 1, pageSize }),
        staleTime: 0,
        retry: false,
      })
      if (current()) { setUncertain(false); setError('') }
    } catch (failure) {
      if (current()) setError(`暂时无法核对邀请码列表，请重新读取后再创建。${errorMessage(failure)}`)
    } finally { if (current()) setCheckingList(false) }
  }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); toast.success('已复制') }
    catch {
      const field = ['new-invitation-code', 'new-invitation-link'].map(id => document.getElementById(id)).find(element => element instanceof HTMLInputElement && element.value === value)
      if (field instanceof HTMLInputElement) { field.focus({ preventScroll: true }); field.select() }
      toast.message('已选中内容，请手动复制。')
    }
  }
  async function create(payload: Record<string, unknown>) {
    if (busy || uncertain || !canIssue) return
    setBusy(true); setError('')
    try {
      const result = await api.post<IssuedInvitation>(`${prefix}/invitations`, payload)
      if (!current()) return
      if (!result.code || !result.invitation?.id) { setUncertain(true); throw new Error('创建回执不完整，请返回列表核对结果。') }
      setIssued(result); setRecorded(false); setView('created')
      await client.invalidateQueries({ queryKey: ['invitations', prefix, sessionId] })
    } catch (failure) {
      if (!current()) return
      const unknown = axios.isAxiosError(failure) && (!failure.response || failure.response.status >= 500)
      if (unknown) setUncertain(true)
      setError(`${errorMessage(failure, '邀请码创建失败。')}${unknown ? ' 创建结果尚未确认，请先返回列表核对，勿重复创建；无法取得原码时可停用该项后重新发放。' : ''}`)
    } finally { if (current()) setBusy(false) }
  }
  async function revoke() {
    const invitation = confirmRevoke
    if (!invitation || busy) return
    setBusy(true); setError('')
    try {
      const result = await api.post<{ status: string }>(`${prefix}/invitations/${encodeURIComponent(invitation.id)}/revoke`)
      if (!current()) return
      if (result.status !== 'revoked') throw new Error('未能确认停用结果，请重新读取列表核对。')
      setConfirmRevoke(null)
      await client.invalidateQueries({ queryKey: ['invitations', prefix, sessionId] })
      toast.success('邀请码已停用')
    } catch (failure) { if (current()) setError(errorMessage(failure, '停用结果未确认，请重新读取列表核对。')) }
    finally { if (current()) setBusy(false) }
  }

  return <>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild><Button ref={trigger} type='button' variant='outline'><UserPlus />{title}</Button></DialogTrigger>
      <DialogContent className='invitations-dialog' onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onInteractOutside={event => { if (busy) event.preventDefault() }} onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll: true }) }}>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{admin ? '管理注册邀请、体验额度与邀请使用情况。邀请码用于新账号注册，与钱包兑换码分开。' : '分享邀请码，让好友注册体验。名额、有效期与体验额度由管理员统一设置。'}</DialogDescription></DialogHeader>
        {admin && <Tabs value={tab} onValueChange={value => { if (!busy && !issued) { setTab(value); setView('list'); setError('') } }}><TabsList className='invitations-tabs'><TabsTrigger value='invitations' disabled={busy || !!issued}>邀请码</TabsTrigger><TabsTrigger value='settings' disabled={busy || !!issued}>邀请设置</TabsTrigger></TabsList></Tabs>}
        <div className='invitations-body scroll-surface'>
          {(error || uncertain) && <Alert variant='destructive'><AlertTitle>操作需要核对</AlertTitle><AlertDescription>{error || '上次创建结果尚未确认，请重新读取邀请码列表，核对后再创建；无法取得原码时可停用该项后重新发放。'}</AlertDescription></Alert>}
          {tab === 'settings' ? settings.isPending ? <Loading label='正在读取邀请设置' /> : settings.isError ? <ReadError error={settings.error} retry={() => { void settings.refetch() }} /> : <PolicyForm key={JSON.stringify(settings.data)} value={settings.data} busy={busy} onBusyChange={setBusy} onError={setError} onSaved={value => { client.setQueryData(['invitation-settings', sessionId], value); void client.invalidateQueries({ queryKey: ['invitations'] }); toast.success('邀请设置已保存') }} />
            : view === 'created' && issued ? <section className='invitations-created' aria-label='新创建的邀请码'>
              <Alert><AlertTitle>邀请码仅本次显示</AlertTitle><AlertDescription>请复制并妥善记录。关闭后只能查看掩码和使用情况，不能重新读取原码。</AlertDescription></Alert>
              <div className='invitations-field'><Label htmlFor='new-invitation-code'>新邀请码</Label><Input id='new-invitation-code' value={issued.code} readOnly autoComplete='off' /><Button type='button' variant='outline' onClick={() => { void copy(issued.code) }}><Copy />复制邀请码</Button></div>
              <div className='invitations-field'><Label htmlFor='new-invitation-link'>邀请注册链接</Label><Input id='new-invitation-link' value={invitationLink(issued.code, window.location.origin)} readOnly autoComplete='off' /></div>
              <p>可注册{issued.invitation.maxUses}人 · 每人体验额度{money(issued.invitation.credit)} · {date(issued.invitation.expiresAt)}到期</p>
              {!admin && <p className='invitations-hint'>好友实际领取额度不高于发码时额度和当前邀请策略上限。</p>}
              <Label className='invitations-check'><Checkbox checked={recorded} onCheckedChange={value => setRecorded(value === true)} />我已复制或记录邀请码</Label>
            </section> : view === 'create' ? <CreateForm admin={admin} policy={list.data?.policy} busy={busy} disabled={uncertain || !canIssue} confirmed={creationConfirmed} onConfirmedChange={setCreationConfirmed} onSubmit={create} />
              : view === 'uses' && selected ? <section className='invitations-uses' aria-label='邀请使用记录'>
                <h3>{selected.label || selected.maskedCode}</h3><p>停用邀请码不会删除已注册账号或收回已发放额度。</p>
                {uses.isPending ? <Loading label='正在读取邀请使用记录' /> : uses.isError ? <ReadError error={uses.error} retry={() => { void uses.refetch() }} /> : !uses.data.items.length ? <p>还没有注册使用记录。</p> : <>
                  <ul className='invitations-list'>{uses.data.items.map(item => <li key={item.userId} className='invitations-card'><div><strong>{item.displayName || '新用户'}</strong><p>{admin ? item.email || item.maskedEmail : item.maskedEmail}</p></div><div><span>{money(item.credit)}</span><p>{date(item.createdAt)}</p></div></li>)}</ul>
                  <Pagination page={usesPage} total={uses.data.total} pending={uses.isFetching} onChange={setUsesPage} />
                </>}
              </section> : list.isPending ? <Loading label='正在读取邀请码' /> : list.isError ? <ReadError error={list.error} retry={() => { void readList() }} /> : <>
                {!admin && <section className='invitations-quota' aria-label='邀请名额'><strong>还可创建{list.data.quota?.availableToIssue || 0}个邀请码</strong><p>总名额{list.data.quota?.limit || 0}人 · 已注册{list.data.quota?.used || 0}人 · 待使用预留{list.data.quota?.reserved || 0}人</p><p>每位好友体验额度{money(list.data.policy.userInviteCredit)}，有效期{list.data.policy.userInviteDays}天。</p>{!list.data.policy.userInvitesEnabled && <p>用户邀请暂未开放，请联系管理员。</p>}</section>}
                {!admin && <p className='invitations-hint'>未使用个人邀请码按当前策略上限发放。实际额度取发码时额度和当前上限中的较低值。</p>}
                <div className='invitations-list-heading'><h3>{admin ? '已发放的邀请码' : '我发出的邀请码'}</h3><Button type='button' size='sm' variant='ghost' disabled={checkingList || list.isFetching} onClick={() => { void readList() }}><RefreshCw />重新读取</Button></div>
                {!list.data.items.length ? <p>还没有邀请码。</p> : <ul className='invitations-list'>{list.data.items.map(item => <li className='invitations-card' key={item.id}>
                  <div className='invitations-card-content'><div className='invitations-card-title'><strong>{item.label || item.maskedCode}</strong><span>{statusLabels[item.status]}</span></div><p><code>{item.maskedCode}</code> · 已注册{item.usedCount}/{item.maxUses}人 · 每人{money(item.credit)}</p>{item.boundEmail && <p>绑定邮箱：{item.boundEmail}</p>}{admin && <p>{item.source === 'admin' ? '管理员发放' : '用户邀请'} · {item.ownerName || item.ownerId}</p>}<p>{date(item.expiresAt)}到期</p></div>
                  <div className='invitations-card-actions'><Button type='button' variant='outline' size='sm' onClick={() => { setSelected(item); setUsesPage(1); setView('uses'); setError('') }}>使用记录</Button><Button type='button' variant='outline' size='sm' disabled={busy || item.status !== 'active'} onClick={() => { setConfirmRevoke(item); setError('') }}>停用</Button></div>
                </li>)}</ul>}
                <Pagination page={page} total={list.data.total} pending={list.isFetching} onChange={setPage} />
                <p className='invitations-hint'>原码仅在创建成功时显示。已过期、已停用和已用完的邀请码保留记录。</p>
              </>}
        </div>
        <DialogFooter className='invitations-footer'>
          {tab === 'settings' ? <><Button type='button' variant='outline' disabled={busy} onClick={() => changeOpen(false)}>关闭</Button><Button type='submit' form='invitation-policy-form' disabled={busy || !settings.data || settings.isError}>{busy && <Loader2 className='animate-spin' />}保存邀请设置</Button></>
            : view === 'create' ? <><Button type='button' variant='outline' disabled={busy} onClick={showList}><ArrowLeft />返回列表</Button><Button type='submit' form='invitation-create-form' disabled={busy || uncertain || !canIssue || !creationConfirmed}>{busy && <Loader2 className='animate-spin' />}创建邀请码</Button></>
              : view === 'created' && issued ? <><Button type='button' variant='outline' onClick={() => changeOpen(false)}>关闭</Button><Button type='button' onClick={() => { void copy(invitationLink(issued.code, window.location.origin)) }}><Copy />复制邀请链接</Button></>
                : view === 'uses' ? <><Button type='button' variant='outline' disabled={busy} onClick={showList}><ArrowLeft />返回列表</Button><Button type='button' variant='outline' disabled={busy} onClick={() => changeOpen(false)}>关闭</Button></>
                  : <><Button type='button' variant='outline' disabled={busy} onClick={() => changeOpen(false)}>关闭</Button><Button type='button' disabled={busy || list.isPending || list.isError || !canIssue} onClick={() => { setView('create'); setCreationConfirmed(false); setError('') }}><UserPlus />创建邀请码</Button></>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>关闭后不能重新读取原码</AlertDialogTitle><AlertDialogDescription>请先复制邀请码或邀请链接。已创建的邀请码仍有效，可以在列表中停用。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续记录</AlertDialogCancel><AlertDialogAction onClick={finishClose}>确认关闭</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <AlertDialog open={!!confirmRevoke} onOpenChange={value => { if (!busy && !value) { setConfirmRevoke(null); setError('') } }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>停用这个邀请码？</AlertDialogTitle><AlertDialogDescription>{confirmRevoke?.label || confirmRevoke?.maskedCode} 将不能用于新的注册。已注册账号和体验额度保留。</AlertDialogDescription></AlertDialogHeader>{error && <p role='alert'>{error}</p>}<AlertDialogFooter><AlertDialogCancel disabled={busy}>取消</AlertDialogCancel><Button type='button' disabled={busy} onClick={() => { void revoke() }}>{busy && <Loader2 className='animate-spin' />}确认停用</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>
}

function Loading({ label }: { label: string }) { return <p className='invitations-status' role='status'><Loader2 className='animate-spin' />{label}</p> }
function ReadError({ error, retry }: { error: unknown; retry: () => void }) { return <Alert variant='destructive'><AlertTitle>暂时无法读取</AlertTitle><AlertDescription><p>{errorMessage(error)}</p><Button type='button' variant='outline' onClick={retry}>重新读取</Button></AlertDescription></Alert> }
function Pagination({ page, total, pending, onChange }: { page: number; total: number; pending: boolean; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  return <div className='invitations-pagination'><p>共{total}项 · 第{page}/{pages}页</p><div><Button type='button' variant='outline' size='sm' disabled={pending || page <= 1} onClick={() => onChange(page - 1)}>上一页</Button><Button type='button' variant='outline' size='sm' disabled={pending || page >= pages} onClick={() => onChange(page + 1)}>下一页</Button></div></div>
}

function CreateForm({ admin, policy, busy, disabled, confirmed, onConfirmedChange, onSubmit }: { admin: boolean; policy?: InvitationPolicy; busy: boolean; disabled: boolean; confirmed: boolean; onConfirmedChange: (value: boolean) => void; onSubmit: (payload: Record<string, unknown>) => Promise<void> }) {
  const [label, setLabel] = useState('')
  const [email, setEmail] = useState('')
  const [maxUses, setMaxUses] = useState('1')
  const [credit, setCredit] = useState('0')
  const [expiresAt, setExpiresAt] = useState(() => localDeadline(7))
  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || disabled || !confirmed) return
    void onSubmit({ label: label.trim(), ...(email.trim() ? { email: email.trim() } : {}), ...(admin ? { maxUses: Number(maxUses), credit: Number(credit), expiresAt: new Date(expiresAt).toISOString() } : {}) })
  }
  return <form id='invitation-create-form' className='invitations-form' onSubmit={submit}>
    <div className='invitations-field'><Label htmlFor='invitation-label'>邀请备注</Label><Input id='invitation-label' autoFocus value={label} maxLength={100} placeholder='例如：第一批创作者体验' disabled={busy} onChange={event => setLabel(event.target.value)} /></div>
    <div className='invitations-field'><Label htmlFor='invitation-email'>绑定邮箱（可选）</Label><Input id='invitation-email' type='email' value={email} maxLength={254} autoComplete='off' placeholder='留空表示不限制邮箱' disabled={busy} onChange={event => setEmail(event.target.value)} /></div>
    {admin ? <><div className='invitations-form-grid'><div className='invitations-field'><Label htmlFor='invitation-max-uses'>最多注册人数</Label><Input id='invitation-max-uses' type='number' min={1} max={100} step={1} value={maxUses} required disabled={busy} onChange={event => setMaxUses(event.target.value)} /></div><div className='invitations-field'><Label htmlFor='invitation-credit'>每人体验额度（元）</Label><Input id='invitation-credit' type='number' min={0} max={10000} step='.01' value={credit} required disabled={busy} onChange={event => setCredit(event.target.value)} /></div></div><div className='invitations-field'><Label htmlFor='invitation-expiry'>到期时间</Label><Input id='invitation-expiry' type='datetime-local' value={expiresAt} required disabled={busy} onChange={event => setExpiresAt(event.target.value)} /><p>请选择未来90天内的时间。</p></div></> : <p>此邀请码仅可注册1人，有效期{policy?.userInviteDays || 0}天，好友体验额度{money(policy?.userInviteCredit || 0)}。</p>}
    <p>凭邀请码注册时，此处额度替代普通注册赠额。邀请码不会给邀请人返佣。</p>
    {!admin && <p>好友领取时仍受当前邀请策略上限约束，实际额度取发码时额度和当前上限中的较低值。</p>}
    <Label className='invitations-check'><Checkbox checked={confirmed} disabled={busy} onCheckedChange={value => onConfirmedChange(value === true)} />我已确认邀请范围及体验额度</Label>
    {!confirmed && <p className='invitations-hint'>确认后，使用底部“创建邀请码”完成发放。</p>}
  </form>
}

function PolicyForm({ value, busy, onBusyChange, onError, onSaved }: { value: InvitationPolicy; busy: boolean; onBusyChange: (busy: boolean) => void; onError: (error: string) => void; onSaved: (value: InvitationPolicy) => void }) {
  const [policy, setPolicy] = useState(value)
  const session = getAuthSession().id
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    onBusyChange(true); onError('')
    try {
      const result = await api.put<InvitationPolicy>('/admin/invitation-settings', policy)
      if (getAuthSession().id === session) { setPolicy(result); onSaved(result) }
    } catch (failure) { if (getAuthSession().id === session) onError(errorMessage(failure, '邀请设置保存结果未确认，请重新读取后核对。')) }
    finally { if (getAuthSession().id === session) onBusyChange(false) }
  }
  return <form id='invitation-policy-form' className='invitations-form' onSubmit={event => { void submit(event) }}>
    <Label className='invitations-check'><Checkbox checked={policy.required} disabled={busy} onCheckedChange={value => setPolicy(current => ({ ...current, required: value === true }))} />注册必须填写邀请码</Label>
    <p>注册总开关仍独立生效；关闭注册时，有效邀请码也不能注册。</p>
    <Label className='invitations-check'><Checkbox checked={policy.userInvitesEnabled} disabled={busy} onCheckedChange={value => setPolicy(current => ({ ...current, userInvitesEnabled: value === true }))} />允许已注册用户邀请好友</Label>
    <div className='invitations-field'><Label htmlFor='user-invite-limit'>每人最多成功邀请人数</Label><Input id='user-invite-limit' type='number' min={0} max={100} step={1} value={policy.userInviteLimit} required disabled={busy} onChange={event => setPolicy(current => ({ ...current, userInviteLimit: Number(event.target.value) }))} /><p>已成功注册持续占用名额；待使用的邀请码预留名额，过期或停用后释放未使用名额。</p></div>
    <div className='invitations-form-grid'><div className='invitations-field'><Label htmlFor='user-invite-credit'>好友体验额度（元）</Label><Input id='user-invite-credit' type='number' min={0} max={10000} step='.01' value={policy.userInviteCredit} required disabled={busy} onChange={event => setPolicy(current => ({ ...current, userInviteCredit: Number(event.target.value) }))} /></div><div className='invitations-field'><Label htmlFor='user-invite-days'>用户邀请码有效天数</Label><Input id='user-invite-days' type='number' min={1} max={90} step={1} value={policy.userInviteDays} required disabled={busy} onChange={event => setPolicy(current => ({ ...current, userInviteDays: Number(event.target.value) }))} /></div></div>
    <p>有效期应用于新发放的用户邀请码。未使用个人邀请码的额度不高于发码时额度和当前策略上限；降低额度会限制旧码，提高额度不会提高旧码额度。用户不能自行提高人数或额度。</p>
  </form>
}

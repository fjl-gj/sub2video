import { useState, type FormEvent } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, RefreshCw, Tickets } from 'lucide-react'
import { toast } from 'sonner'
import { PageError } from '@/components/page-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { ADMIN_PAGE_SIZE, AdminLoadingRow, AdminPagination, AdminSearch, formatDate, formatMoney } from './admin-components'
import type { AdminPage, AdminRedeemCode, AdminRedeemUse } from './contracts'
import { Check, SaveFooter } from './form-controls'

const statuses: Record<AdminRedeemCode['status'], string> = { active: '可使用', revoked: '已停用', expired: '已过期', exhausted: '已用完' }

export function RedeemCodesButton() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [title, setTitle] = useState('兑换码管理')
  return <><Button variant="outline" onClick={() => { setTitle('兑换码管理'); setOpen(true) }}><Tickets />兑换码管理</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
      <DialogContent className="admin-dialog-wide admin-operations-dialog">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>查看发放与使用记录，停用后停止后续兑换。</DialogDescription></DialogHeader>
        <div className="admin-operations-body">{open && <RedeemCodes onTitleChange={setTitle} onBusyChange={setBusy} />}</div>
      </DialogContent>
    </Dialog>
  </>
}

export function RedeemCodes({ onTitleChange, onBusyChange, onReview }: { onTitleChange: (title: string) => void; onBusyChange: (busy: boolean) => void; onReview?: (verified: boolean) => void }) {
  const [search, setSearch] = useState('')
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<AdminRedeemCode | null>(null)
  const [view, setView] = useState<'list' | 'uses' | 'revoke'>('list')
  const [busy, setBusy] = useState(false)
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['admin', 'redeem-codes', page, keyword, status],
    placeholderData: keepPreviousData,
    enabled: view === 'list',
    refetchOnReconnect: !onReview,
    queryFn: () => api.get<AdminPage<AdminRedeemCode>>('/admin/redeem-codes', { page, pageSize: ADMIN_PAGE_SIZE, keyword: keyword || undefined, status: status === 'all' ? undefined : status }),
  })
  function back() { onReview?.(false); setView('list'); setSelected(null); onTitleChange('兑换码管理') }
  function show(code: AdminRedeemCode, next: 'uses' | 'revoke') { onReview?.(false); setSelected(code); setView(next); onTitleChange(next === 'uses' ? '兑换码使用记录' : '停用兑换码') }
  async function refresh() {
    onReview?.(false)
    try {
      const result = await query.refetch({ throwOnError: true })
      if (result.data && (result.data.items === null || Array.isArray(result.data.items)) && Number.isFinite(result.data.total)) onReview?.(true)
    } catch { /* The existing query error keeps verification blocked. */ }
  }
  function saving(value: boolean) { setBusy(value); onBusyChange(value) }
  if (selected && view !== 'list') return <div className="admin-form">
    <div><Button variant="ghost" size="sm" disabled={busy} onClick={back}><ArrowLeft />返回兑换码列表</Button></div>
    <p className="admin-notice">{selected.label || '未填写用途备注'} · {selected.maskedCode} · 每次 {formatMoney(selected.amount)}</p>
    {view === 'uses' ? <RedeemUses key={selected.id} code={selected} /> : <RevokeCode code={selected} onCancel={back} onBusyChange={saving} onSaved={() => { void queryClient.invalidateQueries({ queryKey: ['admin', 'redeem-codes'] }); back() }} />}
  </div>
  return <div className="admin-form">
    <AdminSearch value={search} onChange={setSearch} label="搜索兑换码" placeholder="搜索用途备注或码尾号" onSearch={() => { onReview?.(false); setPage(1); setKeyword(search.trim()) }} onRefresh={() => { void refresh() }} refreshing={query.isFetching}>
      <Select value={status} onValueChange={value => { onReview?.(false); setStatus(value); setPage(1) }}><SelectTrigger className="w-36" aria-label="兑换码状态"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">全部状态</SelectItem>{Object.entries(statuses).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select>
    </AdminSearch>
    {query.isError ? <PageError error={query.error} retry={() => { void query.refetch() }} /> : <>
      <div className="admin-panel" aria-busy={query.isFetching} inert={query.isPlaceholderData}>
        <Table density="compact" className="admin-finance-table" aria-label="兑换码列表"><TableHeader><TableRow><TableHead>兑换码</TableHead><TableHead>金额 / 次数</TableHead><TableHead>状态</TableHead><TableHead>时间</TableHead><TableHead className="text-end">操作</TableHead></TableRow></TableHeader>
          <TableBody>{query.isPending ? <AdminLoadingRow columns={5} /> : (query.data?.items?.length ?? 0) === 0 ? <TableRow><TableCell colSpan={5}>没有匹配的兑换码</TableCell></TableRow> : query.data?.items?.map(code => <TableRow key={code.id}>
            <TableCell><div className="admin-record-main"><p className="admin-record-title">{code.label || '未填写用途备注'}</p><p className="admin-record-meta">{code.maskedCode}</p></div></TableCell>
            <TableCell><p>{formatMoney(code.amount)}</p><p className="admin-record-meta">已用 {code.usedCount} / {code.maxUses ?? '不限'} 次</p></TableCell>
            <TableCell><Badge variant={code.status === 'active' ? 'secondary' : 'outline'}>{statuses[code.status] || code.status}</Badge></TableCell>
            <TableCell><div className="admin-finance-dates"><p className="admin-record-meta">发放 {formatDate(code.createdAt)}</p><p className="admin-record-meta">到期 {code.expiresAt ? formatDate(code.expiresAt) : '永久有效'}</p>{code.revokedAt && <p className="admin-record-meta">停用 {formatDate(code.revokedAt)}</p>}</div></TableCell>
            <TableCell><div className="flex justify-end gap-1"><Button variant="ghost" size="sm" onClick={() => show(code, 'uses')} aria-label={`查看 ${code.maskedCode} 使用记录`}>使用记录</Button>{code.status === 'active' && <Button variant="ghost" size="sm" onClick={() => show(code, 'revoke')} aria-label={`停用 ${code.maskedCode}`}>停用</Button>}</div></TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      {query.isSuccess && query.data.total > 0 && <AdminPagination page={query.isPlaceholderData ? query.data.page : page} total={query.data.total} onChange={value => { onReview?.(false); setPage(value) }} disabled={query.isFetching || query.isPlaceholderData} />}
    </>}
  </div>
}

function RedeemUses({ code }: { code: AdminRedeemCode }) {
  const [page, setPage] = useState(1)
  const query = useQuery({ queryKey: ['admin', 'redeem-code-uses', code.id, page], placeholderData: keepPreviousData, queryFn: () => api.get<AdminPage<AdminRedeemUse>>(`/admin/redeem-codes/${encodeURIComponent(code.id)}/uses`, { page, pageSize: ADMIN_PAGE_SIZE }) })
  return <div className="admin-form">
    <div className="flex flex-wrap items-center justify-between gap-3"><p>已使用 {query.data?.total ?? code.usedCount} 次</p><Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => { void query.refetch() }}><RefreshCw />刷新使用记录</Button></div>
    {query.isError ? <PageError error={query.error} retry={() => { void query.refetch() }} /> : <>
      <div className="admin-panel" aria-busy={query.isFetching} inert={query.isPlaceholderData}>
        <Table density="compact" className="admin-finance-table" aria-label="兑换码使用记录"><TableHeader><TableRow><TableHead>客户</TableHead><TableHead>兑换金额</TableHead><TableHead>兑换时间</TableHead></TableRow></TableHeader>
          <TableBody>{query.isPending ? <AdminLoadingRow columns={3} /> : (query.data?.items?.length ?? 0) === 0 ? <TableRow><TableCell colSpan={3}>尚未使用</TableCell></TableRow> : query.data?.items?.map(use => <TableRow key={use.id}><TableCell><div className="admin-record-main"><p className="admin-record-title">{use.displayName || '未设置姓名'}</p><p className="admin-record-meta">{use.email}</p><p className="admin-record-meta">{use.userId}</p></div></TableCell><TableCell>{formatMoney(use.amount)}</TableCell><TableCell>{formatDate(use.createdAt)}</TableCell></TableRow>)}</TableBody>
        </Table>
      </div>
      {query.isSuccess && query.data.total > 0 && <AdminPagination page={query.isPlaceholderData ? query.data.page : page} total={query.data.total} onChange={setPage} disabled={query.isFetching || query.isPlaceholderData} />}
    </>}
  </div>
}

function RevokeCode({ code, onCancel, onSaved, onBusyChange }: { code: AdminRedeemCode; onCancel: () => void; onSaved: () => void; onBusyChange: (busy: boolean) => void }) {
  const [confirmed, setConfirmed] = useState(false)
  const mutation = useMutation({
    mutationFn: async () => {
      const result = await api.post<{ id: string; revokedAt: string; alreadyRevoked: boolean }>(`/admin/redeem-codes/${encodeURIComponent(code.id)}/revoke`)
      if (result.id !== code.id || !result.revokedAt) throw new Error('未能确认停用结果，请返回列表刷新核对。')
      return result
    },
    onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false),
    onSuccess: result => { toast.success(result.alreadyRevoked ? '兑换码已经停用' : '兑换码已停用'); onSaved() },
  })
  function submit(event: FormEvent) { event.preventDefault(); if (confirmed && !mutation.isPending) mutation.mutate() }
  return <form className="admin-form" onSubmit={submit}>
    <p>停用后无法恢复。已兑换的余额和历史记录保留；提交时以服务端核实的使用情况为准。</p>
    <Check label="我已确认停止此兑换码的后续兑换" checked={confirmed} onChange={setConfirmed} />
    <SaveFooter busy={mutation.isPending} error={mutation.error} disabled={!confirmed} label="确认停用兑换码" onCancel={onCancel} />
  </form>
}

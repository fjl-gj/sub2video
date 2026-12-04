import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { ADMIN_PAGE_SIZE, AdminLoadingRow, AdminPagination, formatDate, formatMoney } from './admin-components'
import type { AdminTransactions } from './contracts'

export function CustomerTransactions({ customerId, onBack }: { customerId: string; onBack: () => void }) {
  const [page, setPage] = useState(1)
  const query = useQuery({
    queryKey: ['admin', 'customer-transactions', customerId, page],
    placeholderData: keepPreviousData,
    queryFn: () => api.get<AdminTransactions>(`/admin/customers/${encodeURIComponent(customerId)}/transactions`, { page, pageSize: ADMIN_PAGE_SIZE }),
  })
  return (
    <div className="admin-form">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft />返回客户资料</Button>
        <Button variant="outline" size="sm" onClick={() => { void query.refetch() }} disabled={query.isFetching}><RefreshCw />刷新流水</Button>
      </div>
      {query.data && <p>当前钱包余额 <strong>{formatMoney(query.data.balance)}</strong></p>}
      {query.isError ? <PageError error={query.error} retry={() => { void query.refetch() }} /> : <>
        <div className="admin-panel" aria-busy={query.isFetching} inert={query.isPlaceholderData}>
          <Table density="compact" className="admin-finance-table" aria-label="客户账务流水">
            <TableHeader><TableRow><TableHead>时间</TableHead><TableHead>类型与说明</TableHead><TableHead className="text-end">变动金额</TableHead><TableHead className="text-end">变动后余额</TableHead><TableHead>关联任务</TableHead></TableRow></TableHeader>
            <TableBody>
              {query.isPending ? <AdminLoadingRow columns={5} /> : (query.data?.items ?? []).length === 0
                ? <TableRow><TableCell colSpan={5}>暂无账务流水</TableCell></TableRow>
                : query.data?.items?.map(item => <TableRow key={item.id}>
                  <TableCell>{formatDate(item.createdAt)}</TableCell>
                  <TableCell><div className="admin-record-main"><p className="admin-record-title">{item.type}</p><p className="admin-record-meta">{item.description || '—'}</p><p className="admin-record-meta">{item.id}</p></div></TableCell>
                  <TableCell className="text-end tabular-nums">{item.amount > 0 ? '+' : ''}{formatMoney(item.amount)}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatMoney(item.balanceAfter)}</TableCell>
                  <TableCell>{item.taskId || '—'}</TableCell>
                </TableRow>)}
            </TableBody>
          </Table>
        </div>
        {query.isSuccess && query.data.total > 0 && <AdminPagination page={query.isPlaceholderData ? query.data.page : page} total={query.data.total} onChange={setPage} disabled={query.isFetching || query.isPlaceholderData} />}
      </>}
    </div>
  )
}

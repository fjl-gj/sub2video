import { useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Users, UserPlus } from 'lucide-react'
import { EmptyState, PageError, PageHeader } from '@/components/page-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { api } from '@/lib/api'
import { AdminInvitations } from '@/features/invitations'
import {
  ADMIN_PAGE_SIZE,
  AdminLoadingRow,
  AdminPagination,
  AdminSearch,
  DetailField,
  formatDate,
  formatMoney,
} from './admin-components'
import type { AdminCustomer, AdminPage } from './contracts'
import { CreateCustomer, CustomerActions } from './customer-actions'
import { IssueCodeButton } from './issue-code'
import { CustomerTransactions } from './customer-transactions'
import { RedeemCodesButton } from './redeem-codes'
import './admin.css'

export function CustomersPage() {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<AdminCustomer | null>(null)
  const [customerMode, setCustomerMode] = useState<string | null>(null)
  const [customerBusy, setCustomerBusy] = useState(false)
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const query = useQuery({
    queryKey: ['admin', 'customers', page, keyword],
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.get<AdminPage<AdminCustomer>>('/admin/customers', {
        page,
        pageSize: ADMIN_PAGE_SIZE,
        keyword: keyword || undefined,
      }),
  })
  const items = query.data?.items ?? []

  return (
    <section className="admin-page">
      <PageHeader title="客户" actions={<><AdminInvitations /><RedeemCodesButton /><IssueCodeButton /><Button onClick={() => setCreateOpen(true)}><UserPlus />创建客户</Button></>} />
      <AdminSearch
        value={search}
        onChange={setSearch}
        label="搜索客户"
        placeholder="搜索姓名或邮箱"
        onSearch={() => {
          setPage(1)
          setKeyword(search.trim())
        }}
        onRefresh={() => {
          void query.refetch()
        }}
        refreshing={query.isFetching}
      />
      <section className="grid min-w-0 grid-cols-1 gap-4" aria-label="管理端客户列表" aria-busy={query.isFetching || query.isPlaceholderData}>
      {query.isFetching && !query.isPending && <span role="status" className="sr-only">正在更新客户</span>}
      <div className="min-w-0" inert={query.isPlaceholderData}>
      {query.isError ? (
        <PageError
          error={query.error}
          retry={() => {
            void query.refetch()
          }}
        />
      ) : query.isSuccess && items.length === 0 ? (
        <EmptyState
          icon={Users}
          title={keyword ? '未找到匹配的客户' : '还没有客户'}
          action={
            keyword ? (
              <Button
                variant="outline"
                onClick={() => {
                  setSearch('')
                  setKeyword('')
                  setPage(1)
                }}
              >
                清空搜索
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="admin-panel">
          <Table density="compact">
            <TableHeader>
              <TableRow>
                <TableHead>客户</TableHead>
                <TableHead>角色</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-end">钱包余额</TableHead>
                <TableHead className="text-end">任务数</TableHead>
                <TableHead>注册时间</TableHead>
                <TableHead className="text-end">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.isPending ? (
                <AdminLoadingRow columns={7} />
              ) : (
                items.map((customer) => (
                  <TableRow key={customer.id}>
                    <TableCell>
                      <div className="font-medium">
                        {customer.displayName || '未设置姓名'}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {customer.email}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {customer.role === 'admin' ? '管理员' : '客户'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          customer.status === 'active' ? 'secondary' : 'outline'
                        }
                      >
                        {customer.status === 'active'
                          ? '正常'
                          : '已冻结'}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {formatMoney(customer.balance)}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {customer.taskCount}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(customer.createdAt)}
                    </TableCell>
                    <TableCell className="text-end">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => { setCustomerMode(null); setLedgerOpen(false); setSelected(customer) }}
                        aria-label={`查看 ${customer.displayName || customer.email}`}
                      >
                        查看
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}
      </div>
      {query.isSuccess && query.data.total > 0 && (
        <AdminPagination
          page={query.isPlaceholderData ? query.data.page : page}
          total={query.data.total}
          onChange={setPage}
          disabled={query.isFetching || query.isPlaceholderData}
        />
      )}
      </section>
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open && !customerBusy) { setSelected(null); setCustomerMode(null) }
        }}
      >
        <DialogContent className={ledgerOpen ? 'admin-dialog-wide admin-operations-dialog' : 'admin-dialog'}>
          <DialogHeader>
            <DialogTitle>{ledgerOpen ? '客户账务流水' : customerMode || '客户资料'}</DialogTitle>
            <DialogDescription>{selected?.email}</DialogDescription>
          </DialogHeader>
          {selected && (ledgerOpen ? <div className="admin-operations-body"><CustomerTransactions key={selected.id} customerId={selected.id} onBack={() => setLedgerOpen(false)} /></div> : (
            <CustomerActions customer={selected} onUpdated={setSelected} onModeChange={setCustomerMode} onBusyChange={setCustomerBusy}><dl className="grid grid-cols-2 gap-6 py-2">
              <DetailField label="姓名">
                {selected.displayName || '未设置'}
              </DetailField>
              <DetailField label="角色">
                {selected.role === 'admin' ? '管理员' : '客户'}
              </DetailField>
              <DetailField label="钱包余额">
                {formatMoney(selected.balance)}
              </DetailField>
              <DetailField label="任务数">{selected.taskCount}</DetailField>
              <DetailField label="账号状态">
                {selected.status === 'active' ? '正常' : '已冻结'}
              </DetailField>
              <DetailField label="注册时间">
                {formatDate(selected.createdAt)}
              </DetailField>
              <div className="col-span-2">
                <DetailField label="客户编号">{selected.id}</DetailField>
              </div>
            </dl><div><Button variant="outline" onClick={() => setLedgerOpen(true)}>查看账务流水</Button></div></CustomerActions>
          ))}
        </DialogContent>
      </Dialog>
      <Dialog open={createOpen} onOpenChange={open => { if (!createBusy) setCreateOpen(open) }}><DialogContent className='admin-dialog' aria-describedby={undefined}><DialogHeader><DialogTitle>创建客户</DialogTitle></DialogHeader>{createOpen && <CreateCustomer onBusyChange={setCreateBusy} onSaved={() => { setCreateOpen(false); void queryClient.invalidateQueries({ queryKey: ['admin', 'customers'] }) }} />}</DialogContent></Dialog>
    </section>
  )
}

export default CustomersPage

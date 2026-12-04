import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ClipboardList } from 'lucide-react'
import { EmptyState, PageError, PageHeader } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { api, errorMessage } from '@/lib/api'
import {
  ADMIN_PAGE_SIZE,
  AdminLoadingRow,
  AdminPagination,
  AdminSearch,
  TaskStatus,
  formatMoney,
} from './admin-components'
import type { AdminPage, AdminTask, AdminTaskDetail } from './contracts'
import { TaskActions } from './task-actions'
import { TaskDiagnostics } from './task-diagnostics'
import { TaskKindBadge, TaskKindFilters, useTaskKindFilter } from '@/features/tasks/task-kind'
import './admin.css'

function TaskDetail({ id, onModeChange, onBusyChange }: { id: string; onModeChange: (title: string | null) => void; onBusyChange: (busy: boolean) => void }) {
  const [editing, setEditing] = useState(false)
  const [requiresRead, setRequiresRead] = useState(false)
  const query = useQuery<AdminTaskDetail>({
    queryKey: ['admin', 'task', id],
    enabled: !editing,
    refetchOnReconnect: !editing,
    refetchInterval: query => !editing && ['排队中', '生成中', 'queued', 'running'].includes(query.state.data?.status ?? '') ? 5000 : false,
    queryFn: async ({ signal }) => {
      const detail = await api.get<AdminTaskDetail>(`/admin/tasks/${encodeURIComponent(id)}`, undefined, { signal })
      if (!detail || detail.id !== id || typeof detail.status !== 'string') throw new Error('任务详情回执不完整，请重新读取。')
      return detail
    },
  })
  async function readTask() {
    const result = await query.refetch({ throwOnError: true, cancelRefetch: true })
    if (!result.data || result.data.id !== id) throw new Error('任务详情回执不完整，请重新读取。')
    setRequiresRead(false)
    return result.data
  }
  if (query.isError && !query.data)
    return (
      <PageError
        error={query.error}
        retry={() => {
          void query.refetch()
        }}
      />
    )
  if (!query.data)
    return (
      <p
        role="status"
        className="py-8 text-center text-sm text-muted-foreground"
      >
        正在加载任务详情…
      </p>
    )
  const task = query.data

  return (
    <TaskActions
      task={task}
      onModeChange={title => { setEditing(title !== null); onModeChange(title) }}
      onBusyChange={onBusyChange}
      onReload={readTask}
      onReadRequired={() => setRequiresRead(true)}
      actionsDisabled={query.isFetching || query.isError || requiresRead}
    >
      {query.isError && <Alert variant="destructive"><AlertTitle>任务详情刷新失败</AlertTitle><AlertDescription>已保留上次读取的详情。{errorMessage(query.error)} 请刷新成功后再操作。</AlertDescription></Alert>}
      {requiresRead && <Alert><AlertTitle>需要重新核对任务</AlertTitle><AlertDescription>任务状态已变化。请点击“刷新任务详情”，成功读取后再选择操作。</AlertDescription></Alert>}
      <TaskDiagnostics task={task} refreshing={query.isFetching} onRefresh={() => { void readTask().catch(() => undefined) }} />
    </TaskActions>
  )
}

export function AdminTasksPage() {
  const { kind, page, setKind, setPage } = useTaskKindFilter()
  const [search, setSearch] = useState('')
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState('all')
  const [selected, setSelected] = useState<AdminTask | null>(null)
  const [detailTitle, setDetailTitle] = useState<string | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const query = useQuery({
    queryKey: ['admin', 'tasks', page, keyword, status, kind],
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.get<AdminPage<AdminTask>>('/admin/tasks', {
        page,
        pageSize: ADMIN_PAGE_SIZE,
        keyword: keyword || undefined,
        status: status === 'all' ? undefined : status,
        kind: kind === 'all' ? undefined : kind,
      }),
  })
  const items = query.data?.items ?? []

  return (
    <section className="admin-page">
      <PageHeader
        title="任务"
        actions={<TaskKindFilters value={kind} onChange={setKind} />}
      />
      <AdminSearch
        value={search}
        onChange={setSearch}
        label="搜索任务"
        placeholder="搜索任务编号、标题或客户"
        onSearch={() => {
          setPage(1)
          setKeyword(search.trim())
        }}
        onRefresh={() => {
          void query.refetch()
        }}
        refreshing={query.isFetching}
      >
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value)
            setPage(1)
          }}
        >
          <SelectTrigger className="w-36" aria-label="任务状态">
            <SelectValue placeholder="全部状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            {['待核对', '排队中', '生成中', '已完成', '失败'].map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </AdminSearch>
      <section className="grid min-w-0 grid-cols-1 gap-4" aria-label="管理端任务列表" aria-busy={query.isFetching || query.isPlaceholderData}>
      {query.isFetching && !query.isPending && <span role="status" className="sr-only">正在更新任务</span>}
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
          icon={ClipboardList}
          title={
            query.isPlaceholderData ? '正在更新任务' : keyword || status !== 'all' || kind !== 'all' ? '没有匹配的任务' : '还没有生成任务'
          }
          action={
            keyword || status !== 'all' || kind !== 'all' ? (
              <Button
                variant="outline"
                onClick={() => {
                  setSearch('')
                  setKeyword('')
                  setStatus('all')
                  setKind('all')
                }}
              >
                清空筛选
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="admin-panel">
          <Table density="compact">
            <TableHeader>
              <TableRow>
                <TableHead>任务</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>客户</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>供应商</TableHead>
                <TableHead className="text-end">费用</TableHead>
                <TableHead>创建时间</TableHead>
                <TableHead className="text-end">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.isPending ? (
                <AdminLoadingRow columns={8} />
              ) : (
                items.map((task) => (
                  <TableRow key={task.id}>
                    <TableCell>
                      <div
                        className="max-w-64 truncate font-medium"
                        title={task.title}
                      >
                        {task.title}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {task.id}
                      </div>
                    </TableCell>
                    <TableCell><TaskKindBadge kind={task.kind} /></TableCell>
                    <TableCell>
                      <div>{task.user || '未设置姓名'}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {task.userEmail}
                      </div>
                    </TableCell>
                    <TableCell>
                      <TaskStatus status={task.status} reviewRequired={task.reviewRequired} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {task.provider || '—'}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {formatMoney(task.cost)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {task.time}
                    </TableCell>
                    <TableCell className="text-end">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => { setDetailTitle(null); setSelected(task) }}
                        aria-label={`查看任务 ${task.id}`}
                      >
                        详情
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
          if (!open && !detailBusy) { setSelected(null); setDetailTitle(null) }
        }}
      >
        <DialogContent className="admin-dialog-wide admin-operations-dialog">
          <DialogHeader>
            <DialogTitle>{detailTitle || '任务详情'}</DialogTitle>
            <DialogDescription className="break-all">
              {selected?.id}
            </DialogDescription>
          </DialogHeader>
          <div className="admin-operations-body">{selected && <TaskDetail id={selected.id} onModeChange={setDetailTitle} onBusyChange={setDetailBusy} />}</div>
        </DialogContent>
      </Dialog>
    </section>
  )
}

export default AdminTasksPage

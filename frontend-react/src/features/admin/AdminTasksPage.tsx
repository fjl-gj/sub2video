import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ClipboardList } from 'lucide-react'
import { EmptyState, PageError, PageHeader } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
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
import { api } from '@/lib/api'
import {
  ADMIN_PAGE_SIZE,
  AdminLoadingRow,
  AdminPagination,
  AdminSearch,
  DetailField,
  TaskStatus,
  formatDate,
  formatMoney,
} from './admin-components'
import type { AdminPage, AdminTask, AdminTaskDetail } from './contracts'
import { TaskActions } from './task-actions'
import { TaskKindBadge, TaskKindFilters, useTaskKindFilter } from '@/features/tasks/task-kind'
import './admin.css'

function TaskDetail({ id, onModeChange, onBusyChange }: { id: string; onModeChange: (title: string | null) => void; onBusyChange: (busy: boolean) => void }) {
  const query = useQuery({
    queryKey: ['admin', 'task', id],
    queryFn: () =>
      api.get<AdminTaskDetail>(`/admin/tasks/${encodeURIComponent(id)}`),
  })
  if (query.isError)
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
    <TaskActions task={task} onModeChange={onModeChange} onBusyChange={onBusyChange}><div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <TaskKindBadge kind={task.kind} />
        <TaskStatus status={task.status} />
        <span className="text-sm text-muted-foreground">{task.mode}</span>
      </div>
      <dl className="grid grid-cols-2 gap-5">
        <div className="col-span-2">
          <DetailField label="任务标题">{task.title}</DetailField>
        </div>
        <DetailField label="客户">{task.user || '未设置姓名'}</DetailField>
        <DetailField label="客户邮箱">{task.userEmail}</DetailField>
        {task.kind === 'image' ? <>
          <DetailField label="图片模型">{task.imageParams?.modelCode || '—'}</DetailField>
          <DetailField label="图片尺寸">{task.imageParams?.size || '—'}</DetailField>
          <DetailField label="图片质量">{task.imageParams?.quality || '—'}</DetailField>
          <DetailField label="数量">{task.imageParams?.count ?? 1} 张</DetailField>
        </> : <>
          <DetailField label="时长">{task.durationSec} 秒</DetailField>
          <DetailField label="分辨率">{task.resolution || '—'}</DetailField>
        </>}
        <DetailField label="费用">{formatMoney(task.cost)}</DetailField>
        <DetailField label="生成进度">{task.progress}%</DetailField>
        <DetailField label="供应商">
          {task.supplierCode || task.provider || '—'}
        </DetailField>
        <DetailField label="执行状态">{task.upstreamStatus || '—'}</DetailField>
        <DetailField label="创建时间">{formatDate(task.createdAt)}</DetailField>
        <DetailField label="更新时间">{formatDate(task.updatedAt)}</DetailField>
      </dl>
      {task.failReason && (
        <div className="admin-notice">
          <p className="mb-2 text-sm font-medium">失败原因</p>
          <p className="break-words text-sm text-muted-foreground">
            {task.failReason}
          </p>
        </div>
      )}
    </div></TaskActions>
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
            {['排队中', '生成中', '已完成', '失败'].map((value) => (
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
                      <TaskStatus status={task.status} />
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
        <DialogContent className="admin-dialog">
          <DialogHeader>
            <DialogTitle>{detailTitle || '任务详情'}</DialogTitle>
            <DialogDescription className="break-all">
              {selected?.id}
            </DialogDescription>
          </DialogHeader>
          {selected && <TaskDetail id={selected.id} onModeChange={setDetailTitle} onBusyChange={setDetailBusy} />}
        </DialogContent>
      </Dialog>
    </section>
  )
}

export default AdminTasksPage

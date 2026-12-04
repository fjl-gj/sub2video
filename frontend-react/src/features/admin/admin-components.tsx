import type { FormEvent, ReactNode } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TableCell, TableRow } from '@/components/ui/table'

export const ADMIN_PAGE_SIZE = 20

export function AdminSearch({
  value,
  onChange,
  onSearch,
  onRefresh,
  refreshing,
  label,
  placeholder,
  children,
}: {
  value: string
  onChange: (value: string) => void
  onSearch: () => void
  onRefresh: () => void
  refreshing: boolean
  label: string
  placeholder: string
  children?: ReactNode
}) {
  function submit(event: FormEvent) {
    event.preventDefault()
    onSearch()
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <form className="flex w-full gap-2 sm:max-w-sm" onSubmit={submit}>
        <Input
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button variant="outline" type="submit" size="icon" aria-label={label}>
          <Search />
        </Button>
      </form>
      {children}
      <Button
        variant="outline"
        className="sm:ms-auto"
        onClick={onRefresh}
        disabled={refreshing}
      >
        <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
        刷新
      </Button>
    </div>
  )
}

export function AdminPagination({
  page,
  total,
  onChange,
  disabled,
}: {
  page: number
  total: number
  onChange: (page: number) => void
  disabled: boolean
}) {
  const totalPages = Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE))
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-sm">
      <span className="text-muted-foreground">共 {total} 条记录</span>
      <div className="flex items-center gap-3">
        <span className="text-muted-foreground">
          第 {page} / {totalPages} 页
        </span>
        <Button
          variant="outline"
          size="icon-sm"
          disabled={disabled || page <= 1}
          onClick={() => onChange(page - 1)}
          aria-label="上一页"
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          disabled={disabled || page >= totalPages}
          onClick={() => onChange(page + 1)}
          aria-label="下一页"
        >
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}

export function AdminLoadingRow({ columns }: { columns: number }) {
  return (
    <TableRow>
      <TableCell
        colSpan={columns}
        className="h-36 text-center text-muted-foreground"
      >
        <span role="status">正在加载…</span>
      </TableCell>
    </TableRow>
  )
}

export function TaskStatus({ status, reviewRequired }: { status: string; reviewRequired?: boolean }) {
  if (reviewRequired) return <Badge variant="outline">待核对</Badge>
  const failed = status === '失败' || status === 'failed'
  const done = status === '已完成' || status === 'completed'
  return (
    <Badge variant={failed ? 'destructive' : done ? 'default' : 'secondary'}>
      {status || '未知'}
    </Badge>
  )
}

export function DetailField({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="space-y-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">{children}</dd>
    </div>
  )
}

export function formatMoney(value: number) {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value)
}

export function formatDate(value?: string) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('zh-CN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Shanghai',
      }).format(date)
}

import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ImageIcon, Pencil, Plus, Power, Server, SlidersHorizontal, Video } from 'lucide-react'
import { toast } from 'sonner'
import { EmptyState, PageError, PageHeader } from '@/components/page-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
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
} from './admin-components'
import type { AdminPage, AdminSupplier } from './contracts'
import { SupplierConfiguration } from './supplier-configuration'
import { PlatformConfiguration } from './catalog-management'
import { VideoPricingDialog } from './video-pricing'
import { WorkflowSelectionDialog } from './workflow-selection'
import './admin.css'

type SupplierForm = {
  code: string
  name: string
  baseUrl: string
  token: string
  enabled: boolean
}

function SupplierEditor({
  supplier,
  onSaved,
  onCancel,
  onBusyChange,
}: {
  supplier: AdminSupplier | null
  onSaved: () => void
  onCancel: () => void
  onBusyChange: (busy: boolean) => void
}) {
  const [form, setForm] = useState<SupplierForm>({
    code: supplier?.code ?? '',
    name: supplier?.name ?? '',
    baseUrl: supplier?.baseUrl ?? '',
    token: '',
    enabled: supplier?.enabled ?? true,
  })
  const save = useMutation({
    onMutate: () => onBusyChange(true),
    mutationFn: async () => {
      const payload = {
        name: form.name.trim(),
        baseUrl: form.baseUrl.trim(),
        enabled: form.enabled,
        ...(form.token.trim() ? { token: form.token.trim() } : {}),
      }
      if (supplier)
        return api.patch<AdminSupplier>(
          `/admin/suppliers/${encodeURIComponent(supplier.id)}`,
          payload,
        )
      return api.post<AdminSupplier>('/admin/suppliers', {
        ...payload,
        code: form.code.trim(),
      })
    },
    onSuccess: () => {
      setForm((current) => ({ ...current, token: '' }))
      toast.success(supplier ? '供应商已更新' : '供应商已添加')
      onSaved()
    },
    onSettled: () => onBusyChange(false),
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!save.isPending && form.name.trim() && (supplier || form.code.trim()))
      save.mutate()
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-2">
        <Label htmlFor="supplier-name">供应商名称</Label>
        <Input
          id="supplier-name"
          value={form.name}
          required
          maxLength={100}
          onChange={(event) => setForm({ ...form, name: event.target.value })}
          placeholder="例如 AutoDL"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="supplier-code">供应商标识</Label>
        <Input
          id="supplier-code"
          value={form.code}
          required
          disabled={!!supplier}
          maxLength={80}
          onChange={(event) => setForm({ ...form, code: event.target.value })}
          placeholder="例如 autodl"
          autoComplete="off"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="supplier-base-url">服务地址</Label>
        <Input
          id="supplier-base-url"
          type="url"
          value={form.baseUrl}
          onChange={(event) =>
            setForm({ ...form, baseUrl: event.target.value })
          }
          placeholder="https://…"
          autoComplete="off"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="supplier-token">
          {supplier?.hasToken ? '更新凭据' : '访问凭据'}
        </Label>
        <Input
          id="supplier-token"
          type="password"
          value={form.token}
          autoComplete="new-password"
          onChange={(event) => setForm({ ...form, token: event.target.value })}
          placeholder={
            supplier?.hasToken ? '留空保留现有凭据' : '填写供应商提供的凭据'
          }
        />
        <p className="text-sm text-muted-foreground">凭据保存后不再显示。</p>
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="supplier-enabled">启用供应商</Label>
        <Switch
          id="supplier-enabled"
          checked={form.enabled}
          onCheckedChange={(enabled) => setForm({ ...form, enabled })}
        />
      </div>
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(save.error, '保存失败，请重试')}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={save.isPending}
          onClick={onCancel}
        >
          取消
        </Button>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? '保存中…' : '保存供应商'}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function SuppliersPage() {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editorBusy, setEditorBusy] = useState(false)
  const [editing, setEditing] = useState<AdminSupplier | null>(null)
  const [toggleTarget, setToggleTarget] = useState<AdminSupplier | null>(null)
  const [configuring, setConfiguring] = useState<AdminSupplier | null>(null)
  const [platformOpen, setPlatformOpen] = useState(false)
  const [videoPricingOpen, setVideoPricingOpen] = useState(false)
  const [workflowSelectionOpen, setWorkflowSelectionOpen] = useState(false)
  const [platformTab, setPlatformTab] = useState<'models' | 'images'>('models')
  const query = useQuery({
    queryKey: ['admin', 'suppliers', page, keyword],
    queryFn: () =>
      api.get<AdminPage<AdminSupplier>>('/admin/suppliers', {
        page,
        pageSize: ADMIN_PAGE_SIZE,
        keyword: keyword || undefined,
      }),
  })
  const items = query.data?.items ?? []
  const toggle = useMutation({
    mutationFn: (supplier: AdminSupplier) =>
      api.patch(`/admin/suppliers/${encodeURIComponent(supplier.id)}`, {
        enabled: !supplier.enabled,
      }),
    onSuccess: () => {
      toast.success(toggleTarget?.enabled ? '供应商已停用' : '供应商已启用')
      setToggleTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'suppliers'] })
    },
  })

  function openEditor(supplier: AdminSupplier | null) {
    setEditing(supplier)
    setEditorOpen(true)
  }

  function openPlatform(tab: 'models' | 'images') {
    setPlatformTab(tab)
    setPlatformOpen(true)
  }

  if (configuring) return <SupplierConfiguration supplier={items.find(item => item.id === configuring.id) || configuring} onBack={() => setConfiguring(null)} />

  return (
    <section className="admin-page">
      <PageHeader
        title="供应商"
        actions={
          <><Button variant='outline' onClick={() => setWorkflowSelectionOpen(true)}><SlidersHorizontal />工作流设置</Button><Button variant='outline' onClick={() => setVideoPricingOpen(true)}><Video />视频定价</Button><Button variant='outline' onClick={() => openPlatform('images')}><ImageIcon />图片配置</Button><Button variant='outline' onClick={() => openPlatform('models')}><SlidersHorizontal />平台配置</Button><Button onClick={() => openEditor(null)}>
            <Plus />
            添加供应商
          </Button></>
        }
      />
      <AdminSearch
        value={search}
        onChange={setSearch}
        label="搜索供应商"
        placeholder="搜索名称或标识"
        onSearch={() => {
          setPage(1)
          setKeyword(search.trim())
        }}
        onRefresh={() => {
          void query.refetch()
        }}
        refreshing={query.isFetching}
      />
      {query.isError ? (
        <PageError
          error={query.error}
          retry={() => {
            void query.refetch()
          }}
        />
      ) : query.isSuccess && items.length === 0 ? (
        <EmptyState
          icon={Server}
          title={keyword ? '未找到匹配的供应商' : '还没有供应商'}
          action={
            <Button
              variant="outline"
              onClick={() =>
                keyword
                  ? (setSearch(''), setKeyword(''), setPage(1))
                  : openEditor(null)
              }
            >
              {keyword ? '清空搜索' : '添加供应商'}
            </Button>
          }
        />
      ) : (
        <div className="admin-panel">
          <Table density="compact">
            <TableHeader>
              <TableRow>
                <TableHead>供应商</TableHead>
                <TableHead>服务地址</TableHead>
                <TableHead>凭据</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-end">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.isPending ? (
                <AdminLoadingRow columns={5} />
              ) : (
                items.map((supplier) => (
                  <TableRow key={supplier.id}>
                    <TableCell>
                      <div className="font-medium">{supplier.name}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {supplier.code}
                      </div>
                    </TableCell>
                    <TableCell>
                      <span
                        className="block max-w-64 truncate text-muted-foreground"
                        title={supplier.baseUrl}
                      >
                        {supplier.baseUrl || '默认地址'}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {supplier.hasToken ? '已配置' : '未配置'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={supplier.enabled ? 'secondary' : 'outline'}
                      >
                        {supplier.enabled ? '已启用' : '已停用'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button variant='ghost' size='sm' aria-label={`配置 ${supplier.name}`} onClick={() => setConfiguring(supplier)}>配置</Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`编辑 ${supplier.name}`}
                          onClick={() => openEditor(supplier)}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`${supplier.enabled ? '停用' : '启用'} ${supplier.name}`}
                          onClick={() => {
                            toggle.reset()
                            setToggleTarget(supplier)
                          }}
                        >
                          <Power />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}
      {query.isSuccess && query.data.total > 0 && (
        <AdminPagination
          page={page}
          total={query.data.total}
          onChange={setPage}
          disabled={query.isFetching}
        />
      )}
      <Dialog
        open={editorOpen}
        onOpenChange={(open) => {
          if (!editorBusy) setEditorOpen(open)
        }}
      >
        <DialogContent className="admin-dialog" aria-describedby={editing ? 'supplier-editor-description' : undefined}>
          <DialogHeader>
            <DialogTitle>{editing ? '编辑供应商' : '添加供应商'}</DialogTitle>
            {editing && <DialogDescription id="supplier-editor-description">凭据留空时保留原值。</DialogDescription>}
          </DialogHeader>
          {editorOpen && (
            <SupplierEditor
              key={editing?.id ?? 'new'}
              supplier={editing}
              onBusyChange={setEditorBusy}
              onCancel={() => setEditorOpen(false)}
              onSaved={() => {
                setEditorOpen(false)
                void queryClient.invalidateQueries({
                  queryKey: ['admin', 'suppliers'],
                })
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!toggleTarget}
        onOpenChange={(open) => {
          if (!open && !toggle.isPending) setToggleTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {toggleTarget?.enabled ? '停用供应商？' : '启用供应商？'}
            </DialogTitle>
            <DialogDescription>
              {toggleTarget?.enabled
                ? `停用“${toggleTarget.name}”后，新任务将不再选用该供应商。`
                : `启用“${toggleTarget?.name ?? ''}”后，可继续使用已配置的生成服务。`}
            </DialogDescription>
          </DialogHeader>
          {toggle.isError && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(toggle.error, '更新失败，请重试')}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={toggle.isPending}
              onClick={() => setToggleTarget(null)}
            >
              取消
            </Button>
            <Button
              disabled={toggle.isPending}
              onClick={() => toggleTarget && toggle.mutate(toggleTarget)}
            >
              {toggle.isPending ? '更新中…' : '确认'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PlatformConfiguration open={platformOpen} onOpenChange={setPlatformOpen} initialTab={platformTab} />
      <VideoPricingDialog open={videoPricingOpen} onOpenChange={setVideoPricingOpen} />
      <WorkflowSelectionDialog open={workflowSelectionOpen} onOpenChange={setWorkflowSelectionOpen} />
    </section>
  )
}

export default SuppliersPage

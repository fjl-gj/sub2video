import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { toast } from 'sonner'
import { EmptyState, PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, errorMessage } from '@/lib/api'
import { Check, Field, SaveFooter } from './form-controls'
import type { AdminOffering, AdminPolicy } from './contracts'

const automatic = 'automatic'
const automaticLabel = '自动选择（最低成本）'
type Policies = { items: AdminPolicy[] }
type Offerings = { items: AdminOffering[] }

function executionId(offering: AdminOffering) {
  return offering.executionId || offering.id
}

function workflowLabel(offering: AdminOffering) {
  const code = offering.workflowCode || offering.upstreamWorkflowId
  const shortCode = code.match(/_u(\d+)$/i)
  return `${shortCode ? `U${shortCode[1]}` : code} · ${offering.supplierName} · ${offering.name}`
}

function unavailable(offering: AdminOffering) {
  return !offering.enabled || ['degraded', 'unavailable'].includes(offering.healthStatus) ||
    ['unavailable', 'exhausted'].includes(offering.quotaStatus || '')
}

function selectionSummary(policy: AdminPolicy, offerings: AdminOffering[]) {
  if (!policy.preferredExecutionId) return automaticLabel
  const offering = offerings.find(item => executionId(item) === policy.preferredExecutionId)
  return offering ? `固定 ${workflowLabel(offering)}${unavailable(offering) ? '（当前不可用）' : ''}` : '固定配置当前不可用'
}

export function WorkflowSelectionDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const client = useQueryClient()
  const [editing, setEditing] = useState<AdminPolicy | null>(null)
  const [editorVersion, setEditorVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const policies = useQuery({
    queryKey: ['admin', 'policies'],
    queryFn: () => api.get<Policies>('/admin/model-configurations'),
    enabled: open,
    staleTime: 0,
  })
  // The unpaged admin contract returns all executions, including other suppliers.
  const offerings = useQuery({
    queryKey: ['admin', 'workflow-offerings'],
    queryFn: () => api.get<Offerings>('/admin/offerings'),
    enabled: open,
    staleTime: 0,
  })

  function closeEditor() { setEditing(null) }
  async function saved() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['admin', 'policies'] }),
      client.invalidateQueries({ queryKey: ['creation-catalog'] }),
      client.invalidateQueries({ queryKey: ['creation-options'] }),
    ])
    setEditing(null)
  }
  async function reload() {
    const [result, executions] = await Promise.all([policies.refetch(), offerings.refetch()])
    if (result.error) throw result.error
    if (executions.error) throw executions.error
    const next = result.data?.items.find(item => item.modelId === editing?.modelId && item.workflowId === editing.workflowId)
    if (!next) throw new Error('该模型与创作模式的设置已不存在，请返回列表核对。')
    setEditing(next)
    setEditorVersion(value => value + 1)
  }

  return <Dialog open={open} onOpenChange={value => {
    if (busy) return
    if (!value) setEditing(null)
    onOpenChange(value)
  }}>
    <DialogContent className={`${editing ? 'admin-dialog' : 'admin-dialog-wide'} admin-workflow-dialog`}>
      <DialogHeader>
        <DialogTitle>{editing ? '调整工作流' : '工作流设置'}</DialogTitle>
        <DialogDescription>按模型和创作模式统一设置，只影响之后的新任务。</DialogDescription>
      </DialogHeader>
      <div className='admin-workflow-body scroll-surface' role='region' aria-label='工作流设置内容' tabIndex={0}>
      {editing && offerings.data ? <WorkflowSelectionForm
        key={`${editing.modelId}:${editing.workflowId}:${editorVersion}`}
        policy={editing}
        offerings={offerings.data.items}
        onSaved={saved}
        onCancel={closeEditor}
        onReload={reload}
        onBusyChange={setBusy}
      /> : policies.isError || offerings.isError ? <PageError
        error={policies.error || offerings.error}
        retry={() => { void policies.refetch(); void offerings.refetch() }}
      /> : !policies.data || !offerings.data ? <p role='status' className='admin-hint'>正在读取工作流设置…</p>
        : !policies.data.items.length ? <EmptyState title='还没有模型与创作模式设置' description='请先在供应商配置中开放对应模型与创作模式。' />
          : <div className='admin-form'>
            <p className='admin-hint'>自动选择会使用能力匹配且采购成本最低的配置。固定工作流不可用时会阻止生成，不会自动切换。</p>
            <div className='admin-panel'><Table density='compact'>
              <TableHeader><TableRow><TableHead>模型 / 创作模式</TableHead><TableHead>工作流</TableHead><TableHead className='text-end'>操作</TableHead></TableRow></TableHeader>
              <TableBody>{policies.data.items.map(policy => <TableRow key={`${policy.modelId}:${policy.workflowId}`}>
                <TableCell><div className='admin-record-main'><p className='admin-record-title'>{policy.modelName}</p><p className='admin-record-meta'>{policy.workflowName}{policy.enabled ? '' : ' · 未向客户端开放'}</p></div></TableCell>
                <TableCell><p className='admin-record-meta'>{selectionSummary(policy, offerings.data.items)}</p></TableCell>
                <TableCell className='text-end'><Button size='sm' variant='ghost' aria-label={`调整工作流 ${policy.modelName} ${policy.workflowName}`} onClick={() => setEditing(policy)}>调整</Button></TableCell>
              </TableRow>)}</TableBody>
            </Table></div>
          </div>}
      </div>
    </DialogContent>
  </Dialog>
}

function WorkflowSelectionForm({ policy, offerings, onSaved, onCancel, onReload, onBusyChange }: {
  policy: AdminPolicy
  offerings: AdminOffering[]
  onSaved: () => Promise<void>
  onCancel: () => void
  onReload: () => Promise<void>
  onBusyChange: (busy: boolean) => void
}) {
  const [selection, setSelection] = useState(policy.preferredExecutionId || automatic)
  const [confirmed, setConfirmed] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [reloadError, setReloadError] = useState<unknown>(null)
  const [needsReload, setNeedsReload] = useState(false)
  const choices = offerings.filter(item => item.modelId === policy.modelId && item.modeId === policy.workflowId && item.executionType === 'workflow')
  const selected = choices.find(item => executionId(item) === selection)
  const missing = selection !== automatic && !selected
  const supported = typeof policy.revision === 'number' && Number.isSafeInteger(policy.revision) && policy.revision >= 0 &&
    Object.hasOwn(policy, 'preferredExecutionId')
  const mutation = useMutation({
    mutationFn: async () => {
      const result = await api.put<{ ok: boolean }>('/admin/model-configurations', {
        modelId: policy.modelId,
        workflowId: policy.workflowId,
        enabled: policy.enabled,
        recommendationRank: policy.recommendationRank,
        displayBadge: policy.displayBadge,
        defaultDuration: policy.defaultDuration,
        defaultResolution: policy.defaultResolution,
        preferredExecutionId: selection === automatic ? null : selection,
        expectedRevision: policy.revision,
      })
      if (result.ok !== true) throw new Error('未能确认工作流设置已保存，请重新读取核对。')
    },
    onMutate: () => onBusyChange(true),
    onSuccess: async () => { toast.success('工作流设置已保存'); await onSaved() },
    onError: error => { if (isAxiosError(error) && error.response?.status === 409) setNeedsReload(true) },
    onSettled: () => onBusyChange(false),
  })
  const busy = mutation.isPending || reloading
  const valid = supported && confirmed && !needsReload && !missing && (!selected || !unavailable(selected))
  async function reload() {
    if (busy) return
    setReloading(true)
    setReloadError(null)
    onBusyChange(true)
    try { await onReload() } catch (error) { setReloadError(error) } finally { setReloading(false); onBusyChange(false) }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (valid && !busy) mutation.mutate()
  }

  return <form className='admin-form' onSubmit={submit}>
    <div><Button type='button' variant='ghost' size='sm' disabled={busy} onClick={onCancel}>返回工作流设置</Button></div>
    <p className='admin-notice'>{policy.modelName} / {policy.workflowName}。固定工作流按其实际能力和采购成本生成，原有任务保持原配置。</p>
    {!supported && <p role='alert' className='admin-form-error'>当前服务尚未提供可保存的工作流设置，请先更新服务并重新读取。</p>}
    <Field label='工作流选择' htmlFor='workflow-selection'>
      <Select value={selection} onValueChange={value => { setSelection(value); setConfirmed(false); mutation.reset() }} disabled={busy}>
        <SelectTrigger id='workflow-selection' aria-label='工作流选择' className='w-full'>
          <SelectValue>{selection === automatic ? automaticLabel : selected ? workflowLabel(selected) : '原固定配置（当前不可用）'}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={automatic}>{automaticLabel}</SelectItem>
          {missing && <SelectItem value={selection}>原固定配置（当前不可用）</SelectItem>}
          {choices.map(item => <SelectItem key={executionId(item)} value={executionId(item)}><span className='break-words whitespace-normal'>{workflowLabel(item)}{unavailable(item) ? '（当前不可用）' : ''}</span></SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
    <p className='admin-hint'>没有所需工作流时，请先在供应商配置中新增执行配置，并核对其能力和采购成本。</p>
    {selected ? <div className='space-y-2'>
      <p className='admin-record-meta'>{selected.workflowCode || selected.upstreamWorkflowId}</p>
      <p className='admin-hint'>{selected.minDurationSec}–{selected.maxDurationSec} 秒 · {selected.resolutions.join(' / ')} · {selected.aspectRatios.join(' / ')}</p>
      <p className='admin-hint'>参考图 {selected.minImages}–{selected.maxImages} 张。保存时会核对有效采购成本；固定后不会改用其他配置。</p>
      {unavailable(selected) && <p role='alert' className='admin-form-error'>此执行配置当前不可用，请先在供应商配置中核对启用状态、可用性和额度。</p>}
    </div> : missing ? <div><p role='alert' className='admin-form-error'>原固定配置已不存在或不属于此模型与模式，请明确选择其他工作流或自动选择。</p><p className='admin-record-meta'>{policy.preferredExecutionId}</p></div>
      : <p className='admin-hint'>按匹配参数的最低采购成本选择；成本相同才使用优先级。</p>}
    <Check label='我已确认此设置用于该模型与创作模式的后续新任务' checked={confirmed} onChange={setConfirmed} disabled={busy} />
    {needsReload && <p role='status' className='admin-form-error'>设置已被其他管理员更新，请重新读取设置后再保存。</p>}
    {!!reloadError && <p role='alert' className='admin-form-error'>{errorMessage(reloadError, '无法重新读取设置，请重试。')}</p>}
    <div><Button type='button' variant='outline' size='sm' disabled={busy} onClick={() => void reload()}>{reloading ? '正在读取…' : '重新读取设置'}</Button><p className='admin-record-meta'>重新读取会放弃当前未保存的选择。</p></div>
    <SaveFooter busy={busy} busyLabel={reloading ? '正在读取…' : '正在保存…'} error={mutation.error} onCancel={onCancel} disabled={!valid} label='保存工作流设置' />
  </form>
}

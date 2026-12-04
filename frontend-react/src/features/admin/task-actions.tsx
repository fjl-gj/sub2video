import { useState, type FormEvent, type ReactNode } from 'react'
import axios from 'axios'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { api, errorMessage } from '@/lib/api'
import { Check, Choice, Field, SaveFooter } from './form-controls'
import type { AdminTaskDetail } from './contracts'

type Resolution = 'resume' | 'refund' | 'continue' | 'retry_delivery' | 'refund_accepted'
const recoveryChoices = {
  continue: '继续查询已受理的视频',
  retry_delivery: '重试已生成图片的交付',
  refund_accepted: '终止交付并按实际账务退款',
}

export function TaskActions({ task, children, onModeChange, onBusyChange, onReload, onReadRequired, actionsDisabled }: {
  task: AdminTaskDetail
  children: ReactNode
  onModeChange: (title: string | null) => void
  onBusyChange: (busy: boolean) => void
  onReload: () => Promise<AdminTaskDetail>
  onReadRequired: () => void
  actionsDisabled: boolean
}) {
  const [draft, setDraft] = useState<{ action: 'cancel' | 'reconcile'; task: AdminTaskDetail } | null>(null)
  const [busy, setBusy] = useState(false)
  const queryClient = useQueryClient()
  const unknown = (task.status === '生成中' || task.status === 'running') && task.upstreamStatus === 'SUBMIT_UNKNOWN' && task.submitUncertain === true
  const recoverable = (task.recoveryActions?.length ?? 0) > 0
  const cancellable = (task.status === '排队中' || task.status === 'queued') && !task.upstreamTaskId && !task.providerRequestId && !task.submitUncertain && !['SUBMITTING', 'SUBMIT_UNKNOWN'].includes(task.upstreamStatus)
  function show(next: 'cancel' | 'reconcile' | null) {
    setDraft(next ? { action: next, task } : null)
    onModeChange(next === 'reconcile' ? recoverable ? '处理交付异常' : '核对提交结果' : next === 'cancel' ? '取消尚未提交的任务' : null)
  }
  function saving(value: boolean) { setBusy(value); onBusyChange(value) }
  function done() {
    show(null)
    void queryClient.invalidateQueries({ queryKey: ['admin', 'task', task.id] })
    void queryClient.invalidateQueries({ queryKey: ['admin', 'tasks'] })
  }
  if (draft) return (
    <div className="admin-form">
      <div><Button variant="ghost" size="sm" disabled={busy} onClick={() => show(null)}><ArrowLeft />返回任务详情</Button></div>
      <TaskActionForm key={`${draft.task.id}-${draft.action}`} task={draft.task} action={draft.action} onSaved={done} onBusyChange={saving} onCancel={() => show(null)} onReadRequired={onReadRequired} onReload={async () => { await onReload(); show(null) }} />
    </div>
  )
  if (!unknown && !cancellable && !recoverable) return children
  return <>{children}<div className="admin-context-actions">
    {(unknown || recoverable) && <Button variant="outline" disabled={actionsDisabled} onClick={() => show('reconcile')}>{recoverable ? '处理交付异常' : '核对上游任务'}</Button>}
    {cancellable && <Button variant="outline" disabled={actionsDisabled} onClick={() => show('cancel')}>取消并按规则退款</Button>}
  </div></>
}

function TaskActionForm({ task, action, onSaved, onBusyChange, onCancel, onReload, onReadRequired }: {
  task: AdminTaskDetail
  action: 'cancel' | 'reconcile'
  onSaved: () => void
  onBusyChange: (busy: boolean) => void
  onCancel: () => void
  onReload: () => Promise<void>
  onReadRequired: () => void
}) {
  const [reading, setReading] = useState(false)
  const [readError, setReadError] = useState('')
  const image = task.kind === 'image'
  const recovery = task.recoveryActions ?? []
  const recovering = action === 'reconcile' && recovery.length > 0
  const [resolution, setResolution] = useState<Resolution>(recovery[0] ?? (image ? 'refund' : 'resume'))
  const [upstreamTaskId, setUpstreamTaskId] = useState(task.providerRequestId || task.upstreamTaskId || '')
  const [evidence, setEvidence] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const knownID = !image && !!(task.providerRequestId || task.upstreamTaskId)
  const evidenceLength = [...evidence.trim()].length
  const validResolution = recovering
    ? recovery.includes(resolution as typeof recovery[number]) && !!task.recoveryVersion
    : resolution === 'refund' ? !knownID : /^[A-Za-z0-9_-]{1,256}$/.test(upstreamTaskId.trim())
  const canSave = confirmed && (action === 'cancel' || evidenceLength >= 10 && evidenceLength <= 1000 && validResolution)
  const mutation = useMutation({
    mutationFn: async () => {
      const result = await api.post<{ task?: { id?: string; status?: string }; refund?: number }>(
        action === 'cancel' ? `/admin/tasks/${encodeURIComponent(task.id)}/cancel` : `/admin/tasks/${encodeURIComponent(task.id)}/reconcile`,
        action === 'cancel' ? undefined : {
          action: resolution,
          ...(resolution === 'resume' ? { upstreamTaskId: upstreamTaskId.trim() } : {}),
          ...(recovering ? { recoveryVersion: task.recoveryVersion } : {}),
          evidence: evidence.trim(), confirmed: true,
        },
      )
      if (result.task?.id !== task.id || typeof result.refund !== 'number' || !Number.isFinite(result.refund) || result.refund < 0 || action === 'cancel' && result.task.status !== '失败') {
        throw new Error('未能确认处理结果，请刷新任务后核对。')
      }
      return result
    },
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
    onError: error => { if (axios.isAxiosError(error) && error.response?.status === 409) onReadRequired() },
    onSuccess: () => {
      toast.success(action === 'cancel' ? '任务已取消，退款以实际流水为准' : '核对结果已保存')
      onSaved()
    },
  })
  const conflict = axios.isAxiosError(mutation.error) && mutation.error.response?.status === 409
  async function reload() {
    if (reading) return
    setReading(true); setReadError(''); onBusyChange(true)
    try { await onReload() }
    catch (error) { setReadError(`未能重新读取任务，已保留填写内容。${errorMessage(error)}`) }
    finally { setReading(false); onBusyChange(false) }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (canSave && !mutation.isPending && !conflict) mutation.mutate()
  }
  const confirmation = action === 'cancel'
    ? '我已核对当前任务尚未提交供应商'
    : resolution === 'resume'
      ? '我已核实该上游任务属于当前平台任务'
      : resolution === 'refund'
        ? '我已获得供应商确认：当前请求未受理且未创建任务'
        : resolution === 'refund_accepted'
          ? '我已确认终止交付，供应商可能已产生成本，退款以实际流水为准'
          : (task.refundAmount ?? 0) > 0
            ? '我已确认保持已有退款，免费补交付，不重新扣款'
            : '我已核对当前任务和恢复依据，同意继续原任务的查询或交付'
  return (
    <form className="admin-form" onSubmit={submit}>
      <p className="admin-notice">{action === 'cancel'
        ? '服务端会再次核对任务尚未提交，并按实际账务退款。'
        : recovering
          ? resolution === 'refund_accepted'
            ? '此操作终止后续交付。供应商可能已经受理并产生成本，退款金额由实际账务决定。'
            : (task.refundAmount ?? 0) > 0
              ? '恢复操作继续处理原任务：保持已有退款，免费补交付，不重新扣款。'
              : '恢复操作继续处理原任务的查询或交付，不会再次提交生成请求。'
          : '请核对供应商记录。超时、单次查不到或网络故障，需要进一步确认实际受理情况。'}</p>
      {action === 'reconcile' && <>
        <Choice id="reconcile-action" label="核对结果" value={resolution} onChange={value => { setResolution(value as Resolution); setConfirmed(false) }} choices={recovering
          ? recovery.map(value => ({ value, label: recoveryChoices[value] }))
          : [...(!image ? [{ value: 'resume', label: '已受理：关联任务并继续查询' }] : []), ...(!knownID ? [{ value: 'refund', label: '供应商确认未受理：退款' }] : [])]} />
        {resolution === 'resume' && <Field label="已核实的上游任务号" htmlFor="reconcile-upstream" hint={knownID ? '请核实已记录的上游任务号。' : '填写已向锁定供应商核实属于本任务的编号。'}>
          <Input id="reconcile-upstream" value={upstreamTaskId} disabled={knownID} required onChange={event => setUpstreamTaskId(event.target.value)} />
        </Field>}
        <Field label="核对依据（10–1000 字）" htmlFor="reconcile-evidence">
          <Textarea id="reconcile-evidence" rows={4} minLength={10} maxLength={1000} required value={evidence} onChange={event => setEvidence(event.target.value)} placeholder="记录核对时间、方式与供应商确认结果。" />
        </Field>
      </>}
      <Check label={confirmation} checked={confirmed} onChange={setConfirmed} />
      {conflict && <Button variant="outline" type="button" disabled={reading} onClick={() => { void reload() }}>{reading ? '正在读取任务…' : '重新读取任务'}</Button>}
      <SaveFooter busy={mutation.isPending || reading} error={readError || mutation.error} disabled={!canSave || conflict} onCancel={onCancel} label={action === 'cancel' ? '确认取消任务' : recovering ? '确认处理' : resolution === 'resume' ? '确认关联并继续查询' : '确认未受理并退款'} />
    </form>
  )
}

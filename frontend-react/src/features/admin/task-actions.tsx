import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ArrowLeft } from 'lucide-react'
import { api } from '@/lib/api'
import { Check, Choice, Field, SaveFooter } from './form-controls'
import type { AdminTaskDetail } from './contracts'

export function TaskActions({ task, children, onModeChange, onBusyChange }: { task: AdminTaskDetail; children: ReactNode; onModeChange: (title: string | null) => void; onBusyChange: (busy: boolean) => void }) {
  const [action, setAction] = useState<'cancel' | 'reconcile' | null>(null)
  const [busy, setBusy] = useState(false)
  const queryClient = useQueryClient()
  const unknown = (task.status === '生成中' || task.status === 'running') && task.upstreamStatus === 'SUBMIT_UNKNOWN' && task.submitUncertain === true
  const cancellable = (task.status === '排队中' || task.status === 'queued') && !task.upstreamTaskId && !task.providerRequestId && !task.submitUncertain && !['SUBMITTING', 'SUBMIT_UNKNOWN'].includes(task.upstreamStatus)
  function show(next: 'cancel' | 'reconcile' | null) { setAction(next); onModeChange(next === 'reconcile' ? '核对提交结果' : next === 'cancel' ? '取消尚未提交的任务' : null) }
  function saving(value: boolean) { setBusy(value); onBusyChange(value) }
  function done() { show(null); void queryClient.invalidateQueries({ queryKey: ['admin', 'task', task.id] }); void queryClient.invalidateQueries({ queryKey: ['admin', 'tasks'] }) }
  if (!unknown && !cancellable) return children
  if (action) return <div className='admin-form'><div><Button variant='ghost' size='sm' disabled={busy} onClick={() => show(null)}><ArrowLeft />返回任务详情</Button></div><TaskActionForm key={`${task.id}-${action}`} task={task} action={action} onSaved={done} onBusyChange={saving} onCancel={() => show(null)} /></div>
  return <>{children}<div className='admin-context-actions'>{unknown && <Button variant='outline' onClick={() => show('reconcile')}>核对上游任务</Button>}{cancellable && <Button variant='outline' onClick={() => show('cancel')}>取消并按规则退款</Button>}</div></>
}

function TaskActionForm({ task, action, onSaved, onBusyChange, onCancel }: { task: AdminTaskDetail; action: 'cancel' | 'reconcile'; onSaved: () => void; onBusyChange: (busy: boolean) => void; onCancel: () => void }) {
  const image = task.kind === 'image'
  const [resolution, setResolution] = useState(image ? 'refund' : 'resume')
  const [upstreamTaskId, setUpstreamTaskId] = useState(task.providerRequestId || task.upstreamTaskId || '')
  const [evidence, setEvidence] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const knownID = !image && !!(task.providerRequestId || task.upstreamTaskId)
  const evidenceLength = [...evidence.trim()].length
  const canSave = confirmed && (action === 'cancel' || (evidenceLength >= 10 && evidenceLength <= 1000 && (resolution === 'refund' ? !knownID : /^[A-Za-z0-9_-]{1,256}$/.test(upstreamTaskId.trim()))))
  const mutation = useMutation({ mutationFn: async () => { const result = await api.post<{ task?: { id?: string; status?: string }; refund?: number }>(action === 'cancel' ? `/admin/tasks/${encodeURIComponent(task.id)}/cancel` : `/admin/tasks/${encodeURIComponent(task.id)}/reconcile`, action === 'cancel' ? undefined : { action: resolution, ...(resolution === 'resume' ? { upstreamTaskId: upstreamTaskId.trim() } : {}), evidence: evidence.trim(), confirmed: true }); if (result.task?.id !== task.id || typeof result.refund !== 'number' || !Number.isFinite(result.refund) || result.refund < 0 || (action === 'cancel' && result.task.status !== '失败')) throw new Error('未能确认处理结果，请刷新任务后核对。'); return result }, onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { toast.success(action === 'cancel' ? '任务已取消，退款以实际流水为准' : '核对结果已保存'); onSaved() } })
  function submit(event: FormEvent) { event.preventDefault(); if (canSave && !mutation.isPending) mutation.mutate() }
  return <form className='admin-form' onSubmit={submit}>
    <p className='admin-notice'>{action === 'cancel' ? '仅取消尚未提交供应商的排队任务。服务端会再次核对状态并按实际账务处理退款。' : '此操作不会重新提交生成请求。超时、单次查不到或网络故障，不能作为供应商未受理的证据。'}</p>
    {action === 'reconcile' && <><Choice id='reconcile-action' label='核对结果' value={resolution} onChange={value => { setResolution(value); setConfirmed(false) }} choices={[...(!image ? [{ value: 'resume', label: '已受理：关联任务并继续查询' }] : []), ...(!knownID ? [{ value: 'refund', label: '供应商确认未受理：退款' }] : [])]} />{resolution === 'resume' && <Field label='已核实的上游任务号' htmlFor='reconcile-upstream' hint={knownID ? '已记录的任务号不能替换，只能核实后继续。' : '仅填写已向锁定供应商核实属于本任务的编号。'}><Input id='reconcile-upstream' value={upstreamTaskId} disabled={knownID} required onChange={event => setUpstreamTaskId(event.target.value)} /></Field>}<Field label='核对依据（10–1000 字）' htmlFor='reconcile-evidence'><Textarea id='reconcile-evidence' rows={4} minLength={10} maxLength={1000} required value={evidence} onChange={event => setEvidence(event.target.value)} placeholder='记录核对时间、方式与供应商确认结果。不要填写 Token 或其他凭据。' /></Field></>}
    <Check label={action === 'cancel' ? '我已核对当前任务尚未提交供应商' : resolution === 'resume' ? '我已核实该上游任务属于当前平台任务' : '我已获得供应商确认：当前请求未受理且未创建任务'} checked={confirmed} onChange={setConfirmed} />
    <SaveFooter busy={mutation.isPending} error={mutation.error} disabled={!canSave} onCancel={onCancel} label={action === 'cancel' ? '确认取消任务' : resolution === 'resume' ? '确认关联并继续查询' : '确认未受理并退款'} />
  </form>
}

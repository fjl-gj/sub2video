import { useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Copy, TicketPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { Check, Field, SaveFooter } from './form-controls'
import { formatDate, formatMoney } from './admin-components'

type IssuedCode = { code: string; amount: number; maxUses: number; expiresAt: string; label: string }
function defaultExpiry() { const next = new Date(Date.now() + 7 * 86400000); return new Date(next.getTime() - next.getTimezoneOffset() * 60000).toISOString().slice(0, 16) }

export function IssueCodeButton() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return <><Button variant='outline' onClick={() => setOpen(true)}><TicketPlus />发放兑换码</Button><Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}><DialogContent className='admin-dialog'><DialogHeader><DialogTitle>发放钱包兑换码</DialogTitle><DialogDescription>凭码兑换余额，发放时不直接改变钱包。</DialogDescription></DialogHeader>{open && <IssueCodeForm onBusyChange={setBusy} onClose={() => setOpen(false)} />}</DialogContent></Dialog></>
}

function IssueCodeForm({ onBusyChange, onClose }: { onBusyChange: (busy: boolean) => void; onClose: () => void }) {
  const [amount, setAmount] = useState('1.00')
  const [maxUses, setMaxUses] = useState('1')
  const [expiresAt, setExpiresAt] = useState(defaultExpiry)
  const [label, setLabel] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const mutation = useMutation({ mutationFn: async () => { const result = await api.post<IssuedCode>('/admin/redeem-codes', { amount: Number(amount), maxUses: Number(maxUses), expiresAt: new Date(expiresAt).toISOString(), label: label.trim() }); if (typeof result.code !== 'string' || !result.code || result.amount !== Number(amount) || result.maxUses !== Number(maxUses)) throw new Error('未能确认兑换码发行结果，请核对后再操作。'); return result }, onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false) })
  const expiry = new Date(expiresAt).getTime()
  const valid = confirmed && Number(amount) >= 0.01 && Number(amount) <= 10000 && /^\d+(\.\d{1,2})?$/.test(amount) && Number.isInteger(Number(maxUses)) && Number(maxUses) >= 1 && Number(maxUses) <= 100 && expiry > Date.now() && expiry <= Date.now() + 90 * 86400000
  function submit(event: FormEvent) { event.preventDefault(); if (valid && !mutation.isPending) mutation.mutate() }
  async function copy() { input.current?.select(); try { if (!navigator.clipboard) throw new Error(); await navigator.clipboard.writeText(mutation.data?.code ?? ''); toast.success('兑换码已复制') } catch { toast.message('已选中兑换码，请手动复制。') } }
  if (mutation.data) return <div className='admin-form'><p className='admin-notice'>完整兑换码仅在这次发行结果中显示。请保存后再关闭。任何持有码的人均可兑换，此码不绑定客户。</p><Input ref={input} aria-label='新发放的兑换码' className='admin-code' value={mutation.data.code} readOnly onFocus={event => event.target.select()} /><dl className='grid grid-cols-2 gap-4'><div><dt className='admin-hint'>每次兑换金额</dt><dd>{formatMoney(mutation.data.amount)}</dd></div><div><dt className='admin-hint'>最多可用次数</dt><dd>{mutation.data.maxUses} 次</dd></div><div className='col-span-2'><dt className='admin-hint'>到期时间</dt><dd>{formatDate(mutation.data.expiresAt)}</dd></div></dl><div className='admin-form-footer'><Button variant='outline' onClick={() => { void copy() }}><Copy />复制兑换码</Button><Button onClick={onClose}>已保存，关闭</Button></div></div>
  return <form className='admin-form' onSubmit={submit}><div className='admin-form-grid'><Field label='每次兑换金额（元）' htmlFor='code-amount'><Input id='code-amount' type='number' min='0.01' max='10000' step='0.01' required value={amount} onChange={event => setAmount(event.target.value)} /></Field><Field label='最大使用次数' htmlFor='code-uses'><Input id='code-uses' type='number' min='1' max='100' step='1' required value={maxUses} onChange={event => setMaxUses(event.target.value)} /></Field><Field label='到期时间' htmlFor='code-expiry' full hint='须为未来时间，最晚 90 天。'><Input id='code-expiry' type='datetime-local' required value={expiresAt} onChange={event => setExpiresAt(event.target.value)} /></Field><Field label='用途备注' htmlFor='code-label' full><Input id='code-label' maxLength={100} value={label} onChange={event => setLabel(event.target.value)} /></Field></div><p className='admin-notice'>兑换码不绑定客户。每次兑换按填写的金额入账，任何持有码的人都可能使用；发放本身不会扣款或增加客户余额。</p><Check label='我已确认兑换金额、使用次数与转交对象' checked={confirmed} onChange={setConfirmed} /><SaveFooter busy={mutation.isPending} error={mutation.error} onCancel={onClose} disabled={!valid} label='确认发放兑换码' /></form>
}

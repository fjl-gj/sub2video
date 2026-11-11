import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ArrowLeft } from 'lucide-react'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Check, Choice, Field, SaveFooter } from './form-controls'
import type { AdminCustomer } from './contracts'

export function CreateCustomer({ onSaved, onBusyChange }: { onSaved: () => void; onBusyChange: (busy: boolean) => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const mutation = useMutation({ mutationFn: async () => { const result = await api.post<{ customer: AdminCustomer }>('/admin/customers', { displayName: name.trim(), email: email.trim(), password }); if (!result.customer?.id) throw new Error('未能确认创建结果，请重新读取客户列表。'); return result }, onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { setPassword(''); toast.success('客户账号已创建，初始余额为 ¥0.00'); onSaved() } })
  function submit(event: FormEvent) { event.preventDefault(); if (!mutation.isPending) mutation.mutate() }
  return <form className='admin-form' onSubmit={submit}>
    <Field label='姓名' htmlFor='new-customer-name'><Input id='new-customer-name' value={name} onChange={event => setName(event.target.value)} required maxLength={64} /></Field>
    <Field label='邮箱' htmlFor='new-customer-email'><Input id='new-customer-email' type='email' autoComplete='off' value={email} onChange={event => setEmail(event.target.value)} required /></Field>
    <Field label='初始密码' htmlFor='new-customer-password' hint='12–72 个字符。请通过安全方式将密码交给客户。'><Input id='new-customer-password' type='password' autoComplete='new-password' value={password} onChange={event => setPassword(event.target.value)} required minLength={12} maxLength={72} /></Field>
    <p className='admin-notice'>初始余额 ¥0.00</p>
    <SaveFooter busy={mutation.isPending} error={mutation.error} label='创建客户' />
  </form>
}

type Action = 'edit' | 'status' | 'password'
export function CustomerActions({ customer, onUpdated, onModeChange, onBusyChange, children }: { customer: AdminCustomer; onUpdated: (customer: AdminCustomer) => void; onModeChange: (title: string | null) => void; onBusyChange: (busy: boolean) => void; children: ReactNode }) {
  const auth = useAuth()
  const queryClient = useQueryClient()
  const [action, setAction] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const own = auth.user?.id === customer.id
  function show(next: Action | null) { setAction(next); onModeChange(next === 'edit' ? '编辑客户资料' : next === 'password' ? '重置客户密码' : next === 'status' ? customer.status === 'active' ? '冻结客户账号' : '解冻客户账号' : null) }
  function saving(value: boolean) { setBusy(value); onBusyChange(value) }
  function saved(next?: AdminCustomer) { if (next) onUpdated(next); show(null); void queryClient.invalidateQueries({ queryKey: ['admin', 'customers'] }); void queryClient.invalidateQueries({ queryKey: ['auth-user'] }) }
  if (action) return <div className='admin-form'><div><Button variant='ghost' size='sm' disabled={busy} onClick={() => show(null)}><ArrowLeft />返回客户资料</Button></div><CustomerActionForm key={`${customer.id}-${action}`} customer={customer} own={own} action={action} onBusyChange={saving} onSaved={saved} onCancel={() => show(null)} /></div>
  return <>{children}<div className='admin-context-actions'><Button variant='outline' size='sm' onClick={() => show('edit')}>编辑资料</Button><Button variant='outline' size='sm' disabled={own} onClick={() => show('status')}>{customer.status === 'active' ? '冻结账号' : '解冻账号'}</Button><Button variant='outline' size='sm' onClick={() => show('password')}>重置密码</Button></div>{own && <p className='admin-hint'>当前登录账号不能冻结或降低自己的权限。</p>}</>
}

function CustomerActionForm({ customer, own, action, onBusyChange, onSaved, onCancel }: { customer: AdminCustomer; own: boolean; action: Action; onBusyChange: (busy: boolean) => void; onSaved: (customer?: AdminCustomer) => void; onCancel: () => void }) {
  const [name, setName] = useState(customer.displayName)
  const [role, setRole] = useState(customer.role)
  const [password, setPassword] = useState('')
  const [repeated, setRepeated] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const needsConfirmation = action !== 'edit' || role !== customer.role
  const mismatch = action === 'password' && repeated.length > 0 && password !== repeated
  const mutation = useMutation({
    mutationFn: async () => {
      const id = encodeURIComponent(customer.id)
      if (action === 'password') { const result = await api.post<{ ok: boolean }>(`/admin/customers/${id}/reset-password`, { newPassword: password }); if (result.ok !== true) throw new Error('未能确认密码重置结果，请核对后再操作。'); return undefined }
      const payload = action === 'status' ? { status: customer.status === 'active' ? 'frozen' : 'active' } : { displayName: name.trim(), ...(role !== customer.role ? { role } : {}) }
      const result = await api.patch<{ customer: AdminCustomer }>(`/admin/customers/${id}`, payload)
      if (result.customer?.id !== customer.id) throw new Error('未能确认客户更新结果，请重新读取资料。')
      return result.customer
    },
    onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: next => { setPassword(''); setRepeated(''); toast.success(action === 'password' ? '密码已重置，旧会话已失效' : '客户资料已更新'); onSaved(next) },
  })
  function submit(event: FormEvent) { event.preventDefault(); if (!mutation.isPending && (!needsConfirmation || confirmed) && !mismatch && (action !== 'password' || password === repeated)) mutation.mutate() }
  return <form className='admin-form' onSubmit={submit}>
    {action === 'edit' && <><Field label='客户姓名' htmlFor='customer-edit-name'><Input id='customer-edit-name' autoFocus value={name} required maxLength={64} onChange={event => setName(event.target.value)} /></Field><Choice id='customer-role' label='账号角色' value={role} onChange={setRole} disabled={own} choices={[{ value: 'user', label: '普通客户' }, { value: 'admin', label: '管理员' }]} /></>}
    {action === 'password' && <><Field label='新密码' htmlFor='customer-new-password'><Input id='customer-new-password' autoFocus type='password' autoComplete='new-password' minLength={12} maxLength={72} required value={password} onChange={event => setPassword(event.target.value)} /></Field><Field label='再次输入新密码' htmlFor='customer-repeat-password'><Input id='customer-repeat-password' type='password' autoComplete='new-password' required value={repeated} onChange={event => setRepeated(event.target.value)} /></Field>{mismatch && <p className='admin-form-error'>两次密码不一致。</p>}</>}
    {needsConfirmation && <><p className='admin-notice'>{action === 'status' ? customer.status === 'active' ? '冻结后，该客户不能继续登录，已有登录会话将失效。' : '解冻后，客户可以重新登录，原会话不会恢复。' : action === 'password' ? '重置后，客户需要使用新密码重新登录。' : '角色变更会使旧会话失效，客户需重新登录。最后一位有效管理员受保护。'}</p><Check label='我已确认操作对象和影响' checked={confirmed} onChange={setConfirmed} /></>}
    <SaveFooter busy={mutation.isPending} error={mutation.error} disabled={(needsConfirmation && !confirmed) || mismatch || (action === 'password' && (!password || password !== repeated))} onCancel={onCancel} label={action === 'password' ? '确认重置密码' : action === 'status' ? customer.status === 'active' ? '确认冻结' : '确认解冻' : '保存客户资料'} />
  </form>
}

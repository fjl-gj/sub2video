import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Check, Loader2, Mail } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { PageError } from '@/components/page-shell'
import { AuthBrand } from './auth-brand'
import './login.css'

export default function RecoveryPage({ reset = false }: { reset?: boolean }) {
  const query = new URLSearchParams(window.location.search)
  const [email, setEmail] = useState(query.get('email') || '')
  const token = query.get('token') || ''
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const settings = useQuery({ queryKey: ['public-settings'], queryFn: () => api.get<{ passwordResetEnabled: boolean }>('/settings/public') })
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || settings.data?.passwordResetEnabled !== true || !email.trim()) return
    if (reset && (!token || password.length < 8 || password !== confirmation)) { setError(!token ? '重置链接无效，请重新获取。' : '请设置至少8位且两次一致的新密码。'); return }
    if (reset && new TextEncoder().encode(password).length > 72) {
      setError('密码的 UTF-8 编码长度最多 72 字节，请缩短后重试。')
      return
    }
    setBusy(true); setError('')
    try {
      await api.post(reset ? '/auth/reset-password' : '/auth/forgot-password', reset ? { email: email.trim(), token, newPassword: password } : { email: email.trim() })
      setDone(true); setPassword(''); setConfirmation('')
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  const enabled = settings.data?.passwordResetEnabled === true
  return <div className="auth-layout"><AuthBrand /><main className="auth-form-side"><div className="auth-form"><a className="auth-back-link" href="/auth/login"><ArrowLeft />返回登录</a><div><h1 className="text-xl font-semibold">{done ? reset ? '密码已更新' : '请查收邮件' : reset ? '设置新密码' : '找回密码'}</h1>{done && <p className="mt-2 text-sm leading-6 text-muted-foreground">{reset ? '请使用新密码登录。' : '如该邮箱已注册，重置链接会发送至该邮箱。'}</p>}</div>{settings.error ? <PageError error={settings.error} retry={() => { void settings.refetch() }} /> : settings.isPending ? <p role="status" className="text-sm text-muted-foreground">正在读取账号设置…</p> : !enabled ? <Alert><Mail /><AlertDescription>密码找回暂未开放，请联系管理员重置密码。</AlertDescription></Alert> : done ? <div className="space-y-5"><span className="auth-complete"><Check /></span><Button asChild className="w-full"><a href="/auth/login">返回登录</a></Button></div> : <form className="space-y-5" onSubmit={submit}><div className="space-y-2"><Label htmlFor="recovery-email">注册邮箱</Label><Input id="recovery-email" type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} disabled={busy} /></div>{reset && <><div className="space-y-2"><Label htmlFor="new-password">新密码</Label><Input id="new-password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /></div><div className="space-y-2"><Label htmlFor="confirm-password">确认新密码</Label><Input id="confirm-password" type="password" autoComplete="new-password" minLength={8} required value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} /></div></>}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}{reset && !token && <p role="alert" className="text-sm text-destructive">重置链接无效，请重新获取。</p>}<Button type="submit" className="w-full" disabled={busy || reset && !token}>{busy && <Loader2 className="animate-spin" />}{reset ? '保存新密码' : '发送重置邮件'}</Button></form>}</div></main></div>
}

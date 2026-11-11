import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { Clapperboard, Eye, EyeOff, Loader2, ArrowRight } from 'lucide-react'
import { Redirect } from '@/components/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { useAuth, safeDestination } from '@/lib/auth'
import { api, errorMessage } from '@/lib/api'
import './login.css'
import { AuthBrand } from './auth-brand'

export default function LoginPage({ admin = false }: { admin?: boolean }) {
  const auth = useAuth()
  const search = useSearch({ strict: false })
  const settings = useQuery({
    queryKey: ['public-settings'],
    queryFn: () =>
      api.get<{ registrationEnabled: boolean; passwordResetEnabled: boolean }>('/settings/public'),
    staleTime: 60000,
  })
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [agree, setAgree] = useState(false)
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const requested = safeDestination(
    search.redirect,
    admin ? '/admin/suppliers' : '/app/create',
  )
  const management = admin
  const destination = management && /^\/admin\/login(?:\/|\?|$)/.test(requested)
    ? '/admin/suppliers'
    : requested
  const formError = error || (management && auth.user && auth.user.role !== 'admin' ? '当前账号没有管理权限，请使用管理员账号登录。' : '')
  if (auth.user && (!management || auth.user.role === 'admin')) return <Redirect to={destination} replace />
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!agree || busy) return
    setBusy(true)
    setError('')
    try {
      await auth.login(email.trim(), password)
    } catch (e) {
      setError(errorMessage(e, '登录失败，请检查邮箱和密码。'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="auth-layout">
      <AuthBrand />
      <main className="auth-form-side">
        <div className="auth-form">
          <div className="flex items-center gap-2 font-semibold lg:hidden">
            <Clapperboard className="size-5" aria-hidden="true" />
            Sub2Video
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {management ? '管理端登录' : '登录'}
            </h1>
          </div>
          <form className="space-y-5" onSubmit={submit}>
            {formError && (
              <Alert variant="destructive">
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="email">邮箱</Label>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="username"
                placeholder="name@example.com"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">密码</Label>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={show ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="输入你的密码"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                  className="pr-12"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0"
                  aria-label={show ? '隐藏密码' : '显示密码'}
                  onClick={() => setShow(!show)}
                >
                  {show ? <EyeOff /> : <Eye />}
                </Button>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="agreement"
                checked={agree}
                onCheckedChange={(value) => setAgree(value === true)}
                disabled={busy}
              />
              <Label
                htmlFor="agreement"
                className="block text-xs font-normal leading-5 text-muted-foreground"
              >
                我已阅读并同意{' '}
                <a href={management ? '/admin/terms' : '/auth/terms'} className="underline underline-offset-4">
                  服务条款
                </a>{' '}
                与{' '}
                <a
                  href={management ? '/admin/privacy' : '/auth/privacy'}
                  className="underline underline-offset-4"
                >
                  隐私政策
                </a>
              </Label>
            </div>
            {!management && settings.data?.passwordResetEnabled && <div className="text-right"><a href="/auth/forgot-password" className="text-xs text-muted-foreground underline underline-offset-4">忘记密码？</a></div>}
            <Button type="submit" className="w-full" disabled={busy || !agree}>
              {busy ? <Loader2 className="animate-spin" /> : null}{management ? '登录管理端' : '登录'}
              <ArrowRight />
            </Button>
          </form>
          {!management && settings.data?.registrationEnabled && (
            <p className="text-center text-sm text-muted-foreground">
              还没有账号？{' '}
              <a
                href={`/auth/register?redirect=${encodeURIComponent(destination)}`}
                className="font-medium text-foreground underline underline-offset-4"
              >
                创建账号
              </a>
            </p>
          )}
        </div>
      </main>
    </div>
  )
}

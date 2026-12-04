import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { ArrowRight, Clapperboard, Eye, EyeOff, Loader2 } from 'lucide-react'
import { Redirect } from '@/components/navigation'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api, errorMessage } from '@/lib/api'
import { safeDestination, useAuth } from '@/lib/auth'
import './login.css'
import { AuthBrand } from './auth-brand'

type PublicSettings = {
  registrationEnabled: boolean
  emailVerifyEnabled: boolean
  invitationRequired?: boolean
}

export default function RegisterPage() {
  const auth = useAuth()
  const search = useSearch({ strict: false })
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [verifyCode, setVerifyCode] = useState('')
  const [inviteCode, setInviteCode] = useState(() => new URLSearchParams(window.location.hash.replace(/^#/, '')).get('invite') || '')
  const [agree, setAgree] = useState(false)
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sendingCode, setSendingCode] = useState(false)
  const [deadline, setDeadline] = useState(0)
  const [remaining, setRemaining] = useState(0)
  const [error, setError] = useState('')
  const [codeNotice, setCodeNotice] = useState('')
  const codeRequest = useRef(0)
  const settings = useQuery({
    queryKey: ['public-settings'],
    queryFn: () => api.get<PublicSettings>('/settings/public'),
    retry: false,
  })
  const destination = safeDestination(
    search.redirect,
  )
  const loginHref = `/auth/login?${new URLSearchParams({ redirect: destination })}`
  const registrationOpen =
    settings.isSuccess && settings.data.registrationEnabled === true
  const verificationRequired = settings.data?.emailVerifyEnabled === true
  const invitationRequired = settings.data?.invitationRequired === true
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  const canSubmit =
    registrationOpen &&
    !!displayName.trim() &&
    validEmail &&
    password.length >= 8 &&
    agree &&
    (!invitationRequired || !!inviteCode.trim()) &&
    (!verificationRequired || /^\d{6}$/.test(verifyCode.trim()))

  useEffect(() => {
    if (!deadline) return
    const timer = window.setInterval(() => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      setRemaining(seconds)
      if (!seconds) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [deadline])

  useEffect(
    () => () => {
      codeRequest.current += 1
    },
    [],
  )

  function changeEmail(value: string) {
    codeRequest.current += 1
    setEmail(value)
    setVerifyCode('')
    setCodeNotice('')
    setError('')
    setSendingCode(false)
    setDeadline(0)
    setRemaining(0)
  }

  function changeInvitation(value: string) {
    codeRequest.current += 1
    setInviteCode(value)
    setVerifyCode('')
    setCodeNotice('')
    setError('')
    setSendingCode(false)
    setDeadline(0)
    setRemaining(0)
  }

  async function requestCode() {
    if (
      !registrationOpen ||
      !verificationRequired ||
      !validEmail ||
      (invitationRequired && !inviteCode.trim()) ||
      sendingCode ||
      busy ||
      remaining > 0
    )
      return
    const request = ++codeRequest.current
    setSendingCode(true)
    setError('')
    setCodeNotice('')
    try {
      const result = await api.post<{ countdown: number }>(
        '/auth/send-verify-code',
        { email: email.trim(), ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}) },
      )
      if (request !== codeRequest.current) return
      const seconds = Number.isFinite(result.countdown)
        ? Math.max(0, Math.ceil(result.countdown))
        : 60
      setRemaining(seconds)
      setDeadline(seconds ? Date.now() + seconds * 1000 : 0)
      setCodeNotice('验证码已请求，请检查邮箱及垃圾邮件。')
    } catch (failure) {
      if (request === codeRequest.current)
        setError(errorMessage(failure, '验证码发送失败，请稍后重试。'))
    } finally {
      if (request === codeRequest.current) setSendingCode(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmit || busy || sendingCode) return
    setBusy(true)
    setError('')
    try {
      await auth.register(
        email.trim(),
        password,
        displayName.trim(),
        verificationRequired ? verifyCode.trim() : '',
        inviteCode.trim(),
      )
    } catch (failure) {
      setError(errorMessage(failure, '注册失败，请稍后重试。'))
    } finally {
      setBusy(false)
    }
  }

  if (auth.user) return <Redirect to={destination} replace />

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
              注册
            </h1>
          </div>

          {settings.isPending ? (
            <p
              className="flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Loader2 className="size-4 animate-spin" />
              正在读取注册设置…
            </p>
          ) : settings.isError ? (
            <Alert variant="destructive">
              <AlertDescription className="space-y-3">
                <p>无法获取注册设置，请稍后重试。</p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={settings.isFetching}
                  onClick={() => void settings.refetch()}
                >
                  重新加载注册设置
                </Button>
              </AlertDescription>
            </Alert>
          ) : !registrationOpen ? (
            <p
              className="text-sm leading-6 text-muted-foreground"
              role="status"
            >
              新账号注册暂未开放，已有账号可以继续登录。
            </p>
          ) : (
            <form className="space-y-4" onSubmit={submit} aria-busy={busy}>
              {error && (
                <Alert variant="destructive">
                  <AlertDescription role="alert">{error}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-2">
                <Label htmlFor="register-invite">{invitationRequired ? '邀请码' : '邀请码（选填）'}</Label>
                <Input id="register-invite" name="inviteCode" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="输入收到的邀请码" value={inviteCode} onChange={event => changeInvitation(event.target.value)} maxLength={80} required={invitationRequired} disabled={busy} aria-describedby="register-invite-help" />
                <p id="register-invite-help" className="text-sm text-muted-foreground">{invitationRequired ? '当前为邀请体验，新账号需要有效邀请码。' : '有邀请码时可填写；邀请码的体验额度将在注册成功后到账。'}</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="register-name">昵称</Label>
                <Input
                  id="register-name"
                  name="displayName"
                  autoComplete="nickname"
                  placeholder="你的创作者昵称"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={60}
                  required
                  disabled={busy}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="register-email">邮箱</Label>
                <Input
                  id="register-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="name@example.com"
                  value={email}
                  onChange={(event) => changeEmail(event.target.value)}
                  required
                  disabled={busy}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="register-password">密码</Label>
                <div className="relative">
                  <Input
                    id="register-password"
                    name="password"
                    type={show ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="至少 8 位密码"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    minLength={8}
                    required
                    disabled={busy}
                    className="pr-12"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute top-0 right-0"
                    aria-label={show ? '隐藏密码' : '显示密码'}
                    aria-pressed={show}
                    disabled={busy}
                    onClick={() => setShow((value) => !value)}
                  >
                    {show ? <EyeOff /> : <Eye />}
                  </Button>
                </div>
              </div>
              {verificationRequired && (
                <div className="space-y-2">
                  <Label htmlFor="register-verify-code">邮箱验证码</Label>
                  <div className="flex gap-2">
                    <Input
                      id="register-verify-code"
                      name="verifyCode"
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      placeholder="6 位验证码"
                      value={verifyCode}
                      onChange={(event) =>
                        setVerifyCode(
                          event.target.value.replace(/\D/g, '').slice(0, 6),
                        )
                      }
                      required
                      disabled={busy}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={
                        !validEmail || (invitationRequired && !inviteCode.trim()) || sendingCode || busy || remaining > 0
                      }
                      onClick={() => void requestCode()}
                    >
                      {sendingCode ? (
                        <Loader2 className="animate-spin" />
                      ) : null}
                      {remaining > 0 ? `${remaining} 秒后重发` : '发送验证码'}
                    </Button>
                  </div>
                  {codeNotice && (
                    <p
                      className="text-xs leading-5 text-muted-foreground"
                      role="status"
                    >
                      {codeNotice}
                    </p>
                  )}
                </div>
              )}
              <div className="flex items-start gap-2.5">
                <Checkbox
                  id="register-agreement"
                  checked={agree}
                  onCheckedChange={(value) => setAgree(value === true)}
                  disabled={busy}
                />
                <Label
                  htmlFor="register-agreement"
                  className="block text-xs font-normal leading-5 text-muted-foreground"
                >
                  我已阅读并同意{' '}
                  <a
                    href="/auth/terms"
                    className="underline underline-offset-4"
                  >
                    服务条款
                  </a>{' '}
                  与{' '}
                  <a
                    href="/auth/privacy"
                    className="underline underline-offset-4"
                  >
                    隐私政策
                  </a>
                </Label>
              </div>
              <Button
                type="submit"
                className="w-full"
                disabled={!canSubmit || busy || sendingCode}
              >
                {busy && <Loader2 className="animate-spin" />}注册并进入
                <ArrowRight />
              </Button>
            </form>
          )}
          <p className="text-center text-sm text-muted-foreground">
            已经有账号？{' '}
            <a
              href={loginHref}
              className="font-medium text-foreground underline underline-offset-4"
            >
              返回登录
            </a>
          </p>
        </div>
      </main>
    </div>
  )
}

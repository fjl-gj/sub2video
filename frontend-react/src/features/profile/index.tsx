import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Loader2 } from 'lucide-react'
import { PageError, PageHeader } from '@/components/page-shell'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { api, errorMessage } from '@/lib/api'
import { type AuthUser } from '@/lib/auth'
import { getAuthSession } from '@/lib/auth-session'
import './profile.css'

type Profile = AuthUser & { createdAt?: string }
type SavedProfile = Pick<Profile, 'id' | 'email' | 'displayName' | 'createdAt'>

function dateLabel(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return '—'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(new Date(value))
}

function validName(value: string) {
  const characters = Array.from(value.trim())
  return characters.length > 0 && characters.length <= 64 && !characters.some(character => {
    const point = character.codePointAt(0) || 0
    return point < 32 || point >= 127 && point <= 159
  })
}

function ProfileEditor({ profile, sessionId }: { profile: Profile; sessionId: string }) {
  const client = useQueryClient()
  const [name, setName] = useState(profile.displayName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const trimmed = name.trim()
  const invalid = !validName(name)
  const queryKey = ['auth-user', sessionId]

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || invalid || trimmed === profile.displayName) return
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      if (getAuthSession().id !== sessionId) throw new Error('登录会话已变化，请重新打开个人资料。')
      const result = await api.patch<SavedProfile>('/auth/me', { displayName: trimmed })
      if (result.id !== profile.id || result.email !== profile.email || !validName(result.displayName))
        throw new Error('无法确认保存结果，请重新读取个人资料。')
      await client.cancelQueries({ queryKey, exact: true })
      if (getAuthSession().id !== sessionId) throw new Error('登录会话已变化，请重新打开个人资料。')
      client.setQueryData<Profile>(queryKey, current => current?.id === result.id ? {
        ...current,
        displayName: result.displayName,
        createdAt: result.createdAt || current.createdAt,
      } : current)
      setName(result.displayName)
      setSaved(true)
      void client.invalidateQueries({ queryKey, exact: true })
    } catch (failure) {
      setError(errorMessage(failure, '个人资料保存失败，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  return <Card><CardContent className="grid gap-6">
    <div className="flex items-center gap-4">
      <Avatar className="size-12"><AvatarFallback>{Array.from(profile.displayName || profile.email)[0]?.toUpperCase()}</AvatarFallback></Avatar>
      <p className="min-w-0 break-words text-base font-medium">{profile.displayName}</p>
    </div>
    <dl className="grid gap-4 text-sm">
      <div className="grid gap-1"><dt className="text-muted-foreground">账号 ID</dt><dd className="break-all select-text">{profile.id}</dd></div>
      <div className="grid gap-1"><dt className="text-muted-foreground">邮箱</dt><dd className="break-all select-text">{profile.email}</dd></div>
      <div className="grid gap-1"><dt className="text-muted-foreground">注册时间</dt><dd>{dateLabel(profile.createdAt)}</dd></div>
    </dl>
    <form className="grid gap-4" onSubmit={submit} aria-busy={busy}>
      <div className="grid gap-2">
        <Label htmlFor="profile-name">昵称</Label>
        <Input id="profile-name" name="displayName" autoComplete="nickname" value={name} maxLength={128} required disabled={busy} aria-invalid={invalid} aria-describedby={invalid ? 'profile-name-error' : undefined} onChange={event => { setName(event.target.value); setSaved(false); setError('') }} />
        {invalid && <p id="profile-name-error" className="text-sm text-destructive">昵称需为 1–64 个字符，且不能包含控制字符。</p>}
      </div>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      <div className="flex flex-wrap items-center justify-between gap-4">
        {saved ? <p role="status" className="flex items-center gap-2 text-sm"><Check className="size-4" aria-hidden="true" />已保存</p> : <span />}
        <Button type="submit" disabled={busy || invalid || trimmed === profile.displayName}>{busy && <Loader2 className="animate-spin" />}{busy ? '保存中…' : '保存修改'}</Button>
      </div>
    </form>
  </CardContent></Card>
}

export default function ProfilePage() {
  const sessionId = getAuthSession().id
  const profile = useQuery({ queryKey: ['auth-user', sessionId], queryFn: () => api.get<Profile>('/auth/me'), staleTime: 0 })
  return <section className="profile-page">
    <PageHeader title="个人资料" />
    {profile.data ? <ProfileEditor key={`${sessionId}:${profile.data.id}`} profile={profile.data} sessionId={sessionId} /> : profile.isError ? <PageError error={profile.error} retry={() => { void profile.refetch() }} /> : <Card><CardContent className="grid gap-6" aria-label="正在读取个人资料" aria-busy="true"><Skeleton className="size-12 rounded-full" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-10 w-full" /></CardContent></Card>}
  </section>
}

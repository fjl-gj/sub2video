import { Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, Outlet, useLocation } from '@tanstack/react-router'
import { Redirect } from '@/components/navigation'
import {
  Clapperboard,
  FolderOpen,
  ListVideo,
  Wallet,
  Trash2,
  Users,
  UserRound,
  Cable,
  ChevronsUpDown,
  LogOut,
  Moon,
  Sun,
  ArrowUpRight,
  Loader2,
  ChevronRight,
} from 'lucide-react'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import { Button } from '@/components/ui/button'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { PageError, PageHeader } from '@/components/page-shell'
import { useAuth } from '@/lib/auth'
import { authPortal } from '@/lib/auth-portal'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import './workspace.css'

const clientNav = [
  { title: '创作', href: '/app/create', icon: Clapperboard },
  { title: '任务', href: '/app/tasks', icon: ListVideo },
  { title: '资产', href: '/app/assets', icon: FolderOpen },
  { title: '回收站', href: '/app/trash', icon: Trash2 },
  { title: '钱包', href: '/app/wallet', icon: Wallet },
]
const adminNav = [
  { title: '供应商', href: '/admin/suppliers', icon: Cable },
  { title: '客户', href: '/admin/customers', icon: Users },
  { title: '任务', href: '/admin/tasks', icon: ListVideo },
]

export function AuthGate({
  admin,
  children,
}: {
  admin?: boolean
  children: ReactNode
}) {
  const auth = useAuth()
  if (!auth.authenticated)
    return (
      <Redirect
        to={admin ? '/admin/login' : '/auth/login'}
        search={{ redirect: window.location.pathname + window.location.search }}
        replace
      />
    )
  if (auth.loading)
    return (
      <div className="flex min-h-svh items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在连接创作空间…
      </div>
    )
  if (auth.error)
    return (
      <main className="mx-auto max-w-lg space-y-4 px-6 py-20">
        <PageError error={auth.error} retry={auth.retry} />
        <Button
          variant="outline"
          onClick={() => {
            void auth.logout().catch(() => undefined)
          }}
        >
          重新登录
        </Button>
      </main>
    )
  if (admin && auth.user?.role !== 'admin')
    return (
      <main className="mx-auto flex min-h-svh w-full max-w-lg flex-col justify-center gap-6 px-6 py-12">
        <PageHeader title="需要管理员账号" />
        <p className="text-sm break-all text-muted-foreground">当前登录：{auth.user?.email}</p>
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <Link to="/admin/login" search={{ redirect: window.location.pathname + window.location.search }}>登录管理账号</Link>
          </Button>
        </div>
      </main>
    )
  return children
}

function WorkspaceNavigation({ admin }: { admin: boolean }) {
  const { pathname } = useLocation()
  const { setOpenMobile } = useSidebar()
  const nav = admin ? adminNav : clientNav
  return (
    <SidebarMenu>
      {nav.map((item) => (
        <SidebarMenuItem key={item.href}>
          <SidebarMenuButton
            asChild
            size="lg"
            isActive={pathname.startsWith(item.href)}
            tooltip={item.title}
            className="workspace-nav-item"
          >
            <Link to={item.href} aria-label={item.title} onClick={() => setOpenMobile(false)}>
              <item.icon aria-hidden="true" />
              <span>{item.title}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

function WorkspaceAccount({ sidebar = false }: { sidebar?: boolean }) {
  const auth = useAuth()
  const identity = auth.user?.displayName || auth.user?.email || '账户'
  const avatar = <Avatar className="size-8 rounded-lg"><AvatarFallback className="rounded-lg text-xs">{identity.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {sidebar ? <SidebarMenuButton size="lg" tooltip={identity} aria-label={identity}>
          {avatar}
          <span className="workspace-account-label min-w-0 flex-1 truncate text-left font-medium">{identity}</span>
          <ChevronsUpDown className="workspace-account-chevron ml-auto size-4" />
        </SidebarMenuButton> : <Button variant="ghost" className="workspace-user" aria-label={identity}>
          {avatar}<span className="workspace-user-name">{identity}</span><ChevronsUpDown className="workspace-user-chevron size-4" />
        </Button>}
      </DropdownMenuTrigger>
      <DropdownMenuContent side={sidebar ? 'top' : 'bottom'} align="end" className="w-60">
        <DropdownMenuLabel>
          {auth.user?.workspaceName || '我的工作空间'}
          <span className="mt-1 block truncate text-xs font-normal text-muted-foreground">{auth.user?.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link to={authPortal === 'admin' ? '/admin/profile' : '/app/profile'}><UserRound />个人资料</Link></DropdownMenuItem>
        <DropdownMenuItem onSelect={() => { void auth.logout().catch(() => undefined) }}>
          <LogOut />退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function WorkspaceContentLoading() {
  return (
    <section className="workspace-content-loading" role="status" aria-label="正在加载页面" aria-busy="true">
      <Skeleton className="h-6 w-32" />
      <div className="workspace-loading-surface"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>
      <span className="sr-only">正在加载页面</span>
    </section>
  )
}

export default function Workspace({ admin = false }: { admin?: boolean }) {
  const auth = useAuth()
  const { pathname } = useLocation()
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    scroll.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [pathname])
  const wallet = useQuery({
    queryKey: ['wallet'],
    queryFn: () => api.get<{ balance: number }>('/client/wallet'),
    enabled: !admin && !!auth.user,
    staleTime: 10000,
  })
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains('dark'),
  )
  const current = (admin ? adminNav : clientNav).find((item) =>
    pathname.startsWith(item.href),
  )
  function toggleTheme() {
    document.documentElement.classList.toggle('dark', !dark)
    localStorage.setItem('s2v-theme', dark ? 'light' : 'dark')
    setDark(!dark)
  }
  return (
    <AuthGate admin={admin}>
      <SidebarProvider className={cn('workspace-shell', pathname.startsWith('/app/create/image') && 'workspace-image-canvas', pathname === '/app/tasks' && 'workspace-task-list')} style={{ '--sidebar-width': 'var(--navigation-width)' } as CSSProperties}>
        <Sidebar variant="sidebar" collapsible="icon">
          <SidebarHeader className="workspace-brand">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild size="lg" tooltip="Sub2Video">
                  <Link to={admin ? '/admin/suppliers' : '/app/create'} aria-label="Sub2Video">
                    <div className="workspace-logo">
                      <Clapperboard className="size-5" aria-hidden="true" />
                    </div>
                    <div className="workspace-brand-label grid text-left leading-tight">
                      <span className="text-base font-semibold tracking-tight">
                        Sub2Video
                      </span>
                    </div>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarHeader>
          <SidebarContent className="workspace-navigation">
            <WorkspaceNavigation admin={admin} />
          </SidebarContent>
          <SidebarFooter className="workspace-account md:hidden">
            <WorkspaceAccount sidebar />
          </SidebarFooter>
        </Sidebar>
        <SidebarInset className="min-w-0">
          <header className="workspace-header">
            <div className="workspace-header-start">
              <SidebarTrigger aria-label="展开或收起导航" />
              <nav className="workspace-context" aria-label="面包屑"><span className="workspace-context-root">{admin ? '管理中心' : '工作空间'}</span><ChevronRight className="workspace-context-root size-3.5" aria-hidden="true" /><span aria-current="page">{pathname.endsWith('/profile') ? '个人资料' : pathname==='/app/trash' ? '回收站' : current?.title || '任务详情'}</span></nav>
            </div>
            <div className="workspace-header-actions">
              {!admin && (
                <Link
                  to="/app/wallet"
                  className="workspace-wallet"
                  aria-label={wallet.data ? '余额 ¥ ' + Number(wallet.data.balance).toFixed(2) : '余额读取中'}
                >
                  <span className="workspace-wallet-label">余额</span>
                  <span className="font-medium text-foreground">
                    {wallet.data
                      ? '¥ ' + Number(wallet.data.balance).toFixed(2)
                      : '—'}
                  </span>
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </Link>
              )}
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleTheme}
                aria-label={dark ? '切换浅色模式' : '切换深色模式'}
              >
                {dark ? <Sun /> : <Moon />}
              </Button>
              <WorkspaceAccount />
            </div>
          </header>
          <div ref={scroll} className="workspace-scroll scroll-surface" role="region" aria-label="页面内容" tabIndex={0}>
            <main id="main-content" className="workspace-main">
              <Suspense fallback={<WorkspaceContentLoading />}>
                <Outlet />
              </Suspense>
            </main>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </AuthGate>
  )
}

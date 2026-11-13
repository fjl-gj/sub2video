import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
  RouterProvider,
} from '@tanstack/react-router'
import { Redirect } from '@/components/navigation'
import { AuthProvider } from '@/lib/auth'
import { authPortal, portalForPath } from '@/lib/auth-portal'
import { Toaster } from '@/components/ui/sonner'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import Workspace, { WorkspaceContentLoading } from '@/components/layout/workspace'
import LoginPage from '@/features/auth/login-page'
import './styles/index.css'

const CreatePage = lazyRouteComponent(() => import('@/features/create'))
const ImageCanvasPage = lazyRouteComponent(() => import('@/features/image-canvas'))
const WalletPage = lazyRouteComponent(() => import('@/features/wallet'))
const AssetsPage = lazyRouteComponent(() => import('@/features/library'))
const TrashPage = lazyRouteComponent(() => import('@/features/trash'))
const ProfilePage = lazyRouteComponent(() => import('@/features/profile'))
const TasksPage = lazyRouteComponent(() => import('@/features/tasks'))
const TaskDetailPage = lazyRouteComponent(() => import('@/features/tasks/task-detail-page'))
const SuppliersPage = lazyRouteComponent(() => import('@/features/admin/SuppliersPage'))
const CustomersPage = lazyRouteComponent(() => import('@/features/admin/CustomersPage'))
const AdminTasksPage = lazyRouteComponent(() => import('@/features/admin/AdminTasksPage'))
const RegisterPage = lazyRouteComponent(() => import('@/features/auth/register-page'))
const RecoveryPage = lazyRouteComponent(() => import('@/features/auth/recovery-page'))
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 10000 },
    mutations: { retry: false },
  },
})

const rootRoute = createRootRoute({
  beforeLoad: ({ location }) => {
    if (portalForPath(location.pathname) !== authPortal)
      throw redirect({ href: location.href, reloadDocument: true, replace: true })
  },
  component: () => (
    <Suspense
      fallback={
        <div className="p-8 text-sm text-muted-foreground">正在加载…</div>
      }
    >
      <Outlet />
      <Toaster />
    </Suspense>
  ),
  notFoundComponent: () => (
    <main className="mx-auto max-w-md space-y-4 px-6 py-24">
      <h1 className="text-xl font-semibold">页面不存在</h1>
      <p className="text-sm text-muted-foreground">
        {authPortal === 'admin' ? '请回到管理端。' : '页面入口已简化，请回到创作空间。'}
      </p>
      <Button asChild>
        <a href={authPortal === 'admin' ? '/admin/suppliers' : '/app/create'}>{authPortal === 'admin' ? '返回管理端' : '返回创作'}</a>
      </Button>
    </main>
  ),
})
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => <Redirect to="/app/create" replace />,
})
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/login',
  component: LoginPage,
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
})
const adminLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/login',
  component: () => <LoginPage admin />,
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
})
const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/register',
  component: RegisterPage,
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
})
const legalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/$legal',
  component: () => <LegalPage legal={legalRoute.useParams().legal} />,
})
const adminTermsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/admin/terms', component: () => <LegalPage legal="terms" /> })
const adminPrivacyRoute = createRoute({ getParentRoute: () => rootRoute, path: '/admin/privacy', component: () => <LegalPage legal="privacy" /> })
const forgotRoute = createRoute({ getParentRoute: () => rootRoute, path: '/auth/forgot-password', component: () => <RecoveryPage /> })
const resetRoute = createRoute({ getParentRoute: () => rootRoute, path: '/auth/reset-password', component: () => <RecoveryPage reset /> })
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/app',
  component: () => <Workspace />,
})
const appIndex = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  component: () => <Redirect to="/app/create" replace />,
})
const createRoutePage = createRoute({
  getParentRoute: () => appRoute,
  path: '/create',
  component: CreatePage,
})
const imageCanvasRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/create/image',
  component: ImageCanvasPage,
  validateSearch: (search: Record<string, unknown>) => ({ project: typeof search.project === 'string' ? search.project : undefined, fromTask: typeof search.fromTask === 'string' ? search.fromTask : undefined }),
})
const taskRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/tasks',
  component: TasksPage,
})
const taskDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/tasks/$taskId',
  component: TaskDetailPage,
})
const assetsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/assets',
  component: AssetsPage,
})
const walletRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/wallet',
  component: WalletPage,
})
const trashRoute = createRoute({getParentRoute: () => appRoute, path:'/trash', component:TrashPage})
const profileRoute = createRoute({getParentRoute: () => appRoute, path:'/profile', component:ProfilePage})
const oldWorks = createRoute({
  getParentRoute: () => appRoute,
  path: '/works',
  component: () => <Redirect to="/app/tasks" replace />,
})
const oldTask = createRoute({
  getParentRoute: () => appRoute,
  path: '/works/$taskId',
  component: () => {
    const { taskId } = oldTask.useParams()
    return <Redirect to={`/app/tasks/${encodeURIComponent(taskId)}`} replace />
  },
})
const oldOverview = createRoute({
  getParentRoute: () => appRoute,
  path: '/overview',
  component: () => <Redirect to="/app/create" replace />,
})
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin',
  component: () => <Workspace admin />,
})
const adminIndex = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  component: () => <Redirect to="/admin/suppliers" replace />,
})
const adminProfileRoute = createRoute({getParentRoute: () => adminRoute, path:'/profile', component:ProfilePage})
const suppliersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/suppliers',
  component: SuppliersPage,
})
const oldSuppliers = createRoute({
  getParentRoute: () => adminRoute,
  path: '/supplier-models',
  component: () => <Redirect to="/admin/suppliers" replace />,
})
const customersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/customers',
  component: CustomersPage,
})
const adminTasksRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/tasks',
  component: AdminTasksPage,
})

function LegalPage({ legal }: { legal: string }) {
  const paragraphs =
    legal === 'privacy'
      ? [
          '我们只收集完成创作、计费和售后所必需的信息。',
          '账号使用邮箱和昵称标识。供应商凭据只保存在管理端，不会下发到客户端。',
          '任务提示词、上传素材和生成结果用于完成你发起的工作流，并按留存策略删除。',
          '当前版本暂未开放在线充值支付。创作消费与退款记录用于余额核算和售后处理。',
        ]
      : [
          '使用 Sub2Video 即表示你同意以下创作与结算规则。',
          '生成任务在提交时预扣费用。确认失败或成功取消的任务，费用退回创作余额，以任务详情和钱包流水为准。任务进入执行或提交结果待核对后暂不可取消；结果尚未确认时，请勿重复提交。',
          '你主动保存的资产计入个人空间额度；任务临时文件按系统留存策略清理。',
          '请勿上传或生成侵犯第三方权利的内容。平台可冻结违规账号。',
        ]
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-6 py-16">
      <h1 className="text-xl font-semibold">
        {legal === 'privacy' ? '隐私政策' : '服务条款'}
      </h1>
      {paragraphs.map((paragraph) => (
        <p key={paragraph} className="text-sm leading-8 text-muted-foreground">
          {paragraph}
        </p>
      ))}
      <Button asChild variant="outline">
        <a href={authPortal === 'admin' ? '/admin/login' : '/auth/login'}>返回登录</a>
      </Button>
    </main>
  )
}

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  adminLoginRoute,
  registerRoute,
  forgotRoute,
  resetRoute,
  legalRoute,
  adminTermsRoute,
  adminPrivacyRoute,
  appRoute.addChildren([
    appIndex,
    createRoutePage,
    imageCanvasRoute,
    taskRoute,
    taskDetailRoute,
    assetsRoute,
    walletRoute,
    trashRoute,
    profileRoute,
    oldWorks,
    oldTask,
    oldOverview,
  ]),
  adminRoute.addChildren([
    adminIndex,
    adminProfileRoute,
    suppliersRoute,
    oldSuppliers,
    customersRoute,
    adminTasksRoute,
  ]),
])
const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  defaultPendingComponent: WorkspaceContentLoading,
  defaultPendingMs: 150,
  defaultPendingMinMs: 0,
})
if (localStorage.getItem('s2v-theme') === 'dark')
  document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
)

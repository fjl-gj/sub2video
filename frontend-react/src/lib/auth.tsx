import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import { authPortal, portalForPath } from './auth-portal'
import {
  beginAuthentication,
  getAuthSession,
  invalidateAuthSession,
  onAuthSessionChange,
  updateAuthTokens,
} from './auth-session'

export type AuthUser = {
  id: string
  email: string
  displayName: string
  role: string
  workspaceName: string
  balance: number
  createdAt?: string
}
type Tokens = { accessToken: string; refreshToken: string }
type AuthContextValue = {
  user: AuthUser | undefined
  loading: boolean
  error: unknown
  authenticated: boolean
  login: (email: string, password: string) => Promise<void>
  register: (
    email: string,
    password: string,
    displayName: string,
    verifyCode?: string,
    inviteCode?: string,
  ) => Promise<void>
  logout: () => Promise<void>
  retry: () => void
}
const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState(getAuthSession)
  const client = useQueryClient()
  useEffect(() => {
    const unsubscribe = onAuthSessionChange((next, previous) => {
      if (next.id !== previous.id) client.clear()
      setSession(next)
    })
    return () => {
      unsubscribe()
    }
  }, [client])
  const query = useQuery({
    queryKey: ['auth-user', session.id],
    queryFn: () => api.get<AuthUser>('/auth/me'),
    enabled: !!session.accessToken,
    retry: false,
    staleTime: 30000,
  })
  async function login(email: string, password: string) {
    const expected = beginAuthentication()
    const result = await api.post<{ token: Tokens; user: AuthUser }>(
      '/auth/login',
      { email, password },
    )
    if (!updateAuthTokens(expected, result.token, 'authenticated'))
      throw new Error('登录会话已变化，请重试。')
    client.setQueryData(['auth-user', expected.id], result.user)
  }
  async function logout() {
    const expected = getAuthSession()
    invalidateAuthSession(expected, 'logout')
    if (expected.refreshToken)
      await api.post('/auth/logout', { refreshToken: expected.refreshToken })
  }
  async function register(
    email: string,
    password: string,
    displayName: string,
    verifyCode = '',
    inviteCode = '',
  ) {
    const expected = beginAuthentication()
    const result = await api.post<{ token: Tokens; user: AuthUser }>(
      '/auth/register',
      { email, password, displayName, verifyCode, ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}) },
    )
    if (!updateAuthTokens(expected, result.token, 'authenticated'))
      throw new Error('登录会话已变化，请重试。')
    client.setQueryData(['auth-user', expected.id], result.user)
  }
  return (
    <AuthContext.Provider
      value={{
        user: query.data,
        loading: !!session.accessToken && query.isPending,
        error: query.error,
        authenticated: !!session.accessToken,
        login,
        register,
        logout,
        retry: () => {
          void query.refetch()
        },
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('AuthProvider is required')
  return context
}

export function safeDestination(
  value: unknown,
  fallback = authPortal === 'admin' ? '/admin/suppliers' : '/app/create',
) {
  if (
    typeof value !== 'string' ||
    !/^\/(app|admin)(\/|$)/.test(value) ||
    value.includes('\\') ||
    /[\r\n]/.test(value)
  )
    return fallback
  try {
    const url = new URL(value, window.location.origin)
    return url.origin === window.location.origin && portalForPath(url.pathname) === authPortal
      ? url.pathname + url.search
      : fallback
  } catch {
    return fallback
  }
}

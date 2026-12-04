import axios, { type AxiosRequestConfig } from 'axios'
import { http } from './http'

type Query = Record<string, string | number | boolean | undefined>
function path(value: string) {
  if (!value.startsWith('/') || value.startsWith('//'))
    throw new Error('请求地址无效')
  return value.startsWith('/api/v1/') ? value.slice('/api/v1'.length) : value
}

export const api = {
  async get<T>(url: string, params?: Query, config?: AxiosRequestConfig): Promise<T> {
    return (await http.get<T>(path(url), { ...config, params })).data
  },
  async post<T>(
    url: string,
    body?: unknown,
    config?: AxiosRequestConfig,
  ): Promise<T> {
    return (await http.post<T>(path(url), body, config)).data
  },
  async put<T>(url: string, body?: unknown): Promise<T> {
    return (await http.put<T>(path(url), body)).data
  },
  async patch<T>(url: string, body?: unknown): Promise<T> {
    return (await http.patch<T>(path(url), body)).data
  },
  async delete<T>(url: string): Promise<T> {
    return (await http.delete<T>(path(url))).data
  },
  async upload<T>(url: string, body: FormData): Promise<T> {
    return (await http.post<T>(path(url), body, { timeout: 60000 })).data
  },
  async blob(url: string): Promise<Blob> {
    return (
      await http.get<Blob>(path(url), { responseType: 'blob', timeout: 60000 })
    ).data
  },
}

export function errorMessage(
  error: unknown,
  fallback = '服务暂时不可用，请稍后重试。',
) {
  if (typeof error === 'string') return error
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as
      { message?: string; error?: string } | undefined
    if (data?.message) return data.message
    if (data?.error) return data.error
    if (error.code === 'ECONNABORTED') return '请求超时，请稍后重试。'
    if (!error.response) return '无法连接服务，请检查网络后重试。'
    if (error.response.status === 401) return '登录已过期，请重新登录。'
    if (error.response.status === 403) return '当前账号没有访问权限。'
    return fallback
  }
  return error instanceof Error ? error.message : fallback
}

export function isDefiniteRejection(error: unknown) {
  if (!axios.isAxiosError(error) || !error.response) return false
  const code = (error.response.data as { code?: string } | undefined)?.code
  return (
    [400, 402].includes(error.response.status) &&
    !!code &&
    [
      'BAD_REQUEST',
      'INSUFFICIENT_BALANCE',
      'PROMPT_REQUIRED',
      'UNAVAILABLE_COMBINATION',
    ].includes(code)
  )
}

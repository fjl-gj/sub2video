import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Source, TaskPayload } from './types'

export type RestoreTaskData = { id: string; title: string; mode: string; modeId?: string; modelId?: string; prompt?: string; projectId?: string; canvasContext?: TaskPayload['canvasContext']; durationSeconds?: number; durationSec?: number; resolution?: string; aspectRatio?: string; generateAudio?: boolean; sourceMeta?: { first?: Source; last?: Source; refs?: Source[]; audio?: Source; audios?: Source[] } }
export function RestoreTask({ taskId, blocked, onApply }: { taskId: string; blocked: boolean; onApply: (task: RestoreTaskData) => void }) {
  const [dismissed, setDismissed] = useState('')
  const [error, setError] = useState('')
  const valid = /^[a-zA-Z0-9_-]{1,128}$/.test(taskId)
  const task = useQuery({ queryKey: ['restore-task', taskId], queryFn: () => api.get<RestoreTaskData>('/client/tasks/' + encodeURIComponent(taskId)), enabled: valid && dismissed !== taskId })
  if (!taskId || dismissed === taskId) return null
  if (!valid) return <PageError error="任务链接无效" />
  if (task.error) return <PageError error={task.error} retry={() => { void task.refetch() }} />
  if (!task.data) return <p role="status" className="text-sm text-muted-foreground">正在读取原任务参数…</p>
  const close = () => { setDismissed(taskId); const url = new URL(window.location.href); for (const key of ['fromTask', 'project', 'canvasNode', 'sourceNode', 'group']) url.searchParams.delete(key); window.history.replaceState(null, '', url.pathname + url.search) }
  return <Dialog open onOpenChange={open => { if (!open) close() }}><DialogContent><DialogHeader><DialogTitle>重新配置这个镜头</DialogTitle><DialogDescription>应用后会替换当前草稿。请检查素材和当前可用能力，重新预估并确认后才会创建新任务。</DialogDescription></DialogHeader><div className="space-y-3"><p className="font-medium">{task.data.title}</p><p className="line-clamp-5 text-sm leading-7 text-muted-foreground">{task.data.prompt || '原任务未保存画面描述'}</p><p className="text-xs text-muted-foreground">{task.data.mode} · {task.data.resolution} · {task.data.aspectRatio}</p>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}{blocked && <p className="text-sm text-muted-foreground">请先恢复草稿或核对尚未确认的提交。</p>}</div><DialogFooter><Button variant="outline" onClick={close}>保留当前草稿</Button><Button disabled={blocked} onClick={() => { try { onApply(task.data); close() } catch (e) { setError(errorMessage(e)) } }}>应用原参数</Button></DialogFooter></DialogContent></Dialog>
}

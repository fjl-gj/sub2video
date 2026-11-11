import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, Clapperboard } from 'lucide-react'
import { api } from '@/lib/api'
import { TaskMedia } from '@/features/tasks/task-media'
import type { TaskItem } from '@/features/tasks/types'
import { Button } from '@/components/ui/button'

export function RecentTasks() {
  const query = useQuery({ queryKey: ['tasks', 'recent-creation'], queryFn: () => api.get<{ items: TaskItem[] }>('/client/tasks', { page: 1, pageSize: 4 }) })
  const tasks = query.data?.items || []
  return <section className="creation-recent" aria-label="最近任务"><div className="creation-recent-heading"><h2>最近任务</h2><Button variant="ghost" size="sm" asChild><Link to="/app/tasks">全部任务<ArrowUpRight /></Link></Button></div>{query.isPending ? <div className="creation-recent-placeholder">正在读取最近任务…</div> : query.error ? <div className="creation-recent-placeholder">最近任务暂时无法读取，<button onClick={() => { void query.refetch() }}>重新加载</button></div> : !tasks.length ? <div className="creation-recent-placeholder"><Clapperboard className="size-5" /><span>暂无任务</span></div> : <div className="creation-recent-grid">{tasks.map(task => <Link to={`/app/tasks/${encodeURIComponent(task.id)}`} className="creation-recent-task" key={task.id}><span className="creation-recent-cover"><TaskMedia url={task.thumbUrl} title={task.title} active={task.status === '生成中' || task.status === '排队中'} /></span><span className="creation-recent-caption"><span className="truncate">{task.title}</span><span className="creation-recent-status" data-state={task.status}>{task.status}</span></span></Link>)}</div>}</section>
}

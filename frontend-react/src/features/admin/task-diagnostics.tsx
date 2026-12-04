import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TaskKindBadge } from '@/features/tasks/task-kind'
import { DetailField, TaskStatus, formatDate, formatMoney } from './admin-components'
import type { AdminTaskDetail } from './contracts'

const eventNames: Record<string, string> = {
  submit_started: '开始提交',
  submitted: '供应商已受理',
  submit_unknown: '提交结果待核对',
  poll: '查询进度',
  polled: '供应商查询结果',
  poll_error: '查询失败',
  configuration_wait: '等待配置恢复',
  delivery_wait: '等待成片交付',
  completed: '完成交付',
  failed: '失败处理',
  reconciled: '管理员核对',
  recovery_required: '交付异常待处理',
  recovery_resolved: '管理员恢复处理',
}
const orderNames: Record<string, string> = { paid: '已扣费', refunded: '已退款', pending: '待处理' }
const recoveryNames: Record<string, string> = { continue: '继续查询原视频任务', retry_delivery: '重试图片交付', refund_accepted: '终止交付并退款', resume: '关联上游任务', refund: '确认未受理并退款' }

export function TaskDiagnostics({ task, refreshing, onRefresh }: {
  task: AdminTaskDetail
  refreshing: boolean
  onRefresh: () => void
}) {
  const events = task.providerEvents ?? []
  const estimatedCost = task.costSnapshot?.estimatedTotal
  const costCurrency = task.costSnapshot?.currency || 'CNY'
  return (
    <div className="admin-task-diagnostics">
      <div className="flex flex-wrap items-center gap-3">
        <TaskKindBadge kind={task.kind} />
        <TaskStatus status={task.status} reviewRequired={task.reviewRequired} />
        <span>{task.mode}</span>
        <Button variant="outline" size="sm" className="ms-auto" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw className={refreshing ? 'animate-spin' : undefined} />刷新任务详情
        </Button>
      </div>
      <dl className="admin-detail-grid">
        <div className="col-span-full"><DetailField label="任务标题">{task.title}</DetailField></div>
        <DetailField label="任务编号">{task.id}</DetailField>
        <DetailField label="客户">{task.user || '未设置姓名'}</DetailField>
        <DetailField label="客户邮箱">{task.userEmail}</DetailField>
        <DetailField label="生成进度">{task.progress}%</DetailField>
        {task.kind === 'image' ? <>
          <DetailField label="图片模型">{task.imageParams?.modelCode || '—'}</DetailField>
          <DetailField label="图片尺寸">{task.imageParams?.size || '—'}</DetailField>
          <DetailField label="图片质量">{task.imageParams?.quality || '—'}</DetailField>
          <DetailField label="数量">{task.imageParams?.count ?? 1} 张</DetailField>
        </> : <>
          <DetailField label="时长">{task.durationSec} 秒</DetailField>
          <DetailField label="分辨率">{task.resolution || '—'}</DetailField>
        </>}
        <DetailField label="任务费用">{formatMoney(task.cost)}</DetailField>
        <DetailField label="采购成本估算">{typeof estimatedCost === 'number' && Number.isFinite(estimatedCost) ? costCurrency === 'CNY' ? formatMoney(estimatedCost) : `${estimatedCost} ${costCurrency}` : '—'}</DetailField>
        <DetailField label="已退款金额">{typeof task.refundAmount === 'number' ? formatMoney(task.refundAmount) : '—'}</DetailField>
        <DetailField label="订单状态">{orderNames[task.orderStatus ?? ''] || task.orderStatus || '—'}</DetailField>
        <DetailField label="创建时间">{formatDate(task.createdAt)}</DetailField>
        <DetailField label="更新时间">{formatDate(task.updatedAt)}</DetailField>
      </dl>
      <section className="space-y-4" aria-label="执行信息">
        <h3 className="admin-section-title">执行信息</h3>
        <dl className="admin-detail-grid">
          <DetailField label="供应商">{task.supplierCode || task.provider || '—'}</DetailField>
          <DetailField label="实际工作流">{task.upstreamWorkflowId || task.executionSnapshot?.workflowCode || task.executionSnapshot?.apiModelCode || '—'}</DetailField>
          <DetailField label="上游任务编号">{task.upstreamTaskId || '—'}</DetailField>
          <DetailField label="供应商请求编号">{task.providerRequestId || '—'}</DetailField>
          <DetailField label="执行状态">{task.upstreamStatus || '—'}</DetailField>
          <DetailField label="查询次数">{task.pollAttempts ?? '—'}</DetailField>
          <DetailField label="下次查询时间">{formatDate(task.nextPollAt ?? undefined)}</DetailField>
          <DetailField label="执行截止时间">{formatDate(task.executionDeadline ?? undefined)}</DetailField>
        </dl>
      </section>
      {task.failReason && <div className="admin-notice"><p className="font-medium">当前异常</p><p className="mt-2 break-words">{task.failReason}</p></div>}
      <section className="space-y-4" aria-label="任务执行记录">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="admin-section-title">执行记录</h3>
          <span className="admin-hint">最近 100 条，最新在前</span>
        </div>
        {events.length === 0 ? <p className="admin-hint">暂无执行记录</p> : <ol className="admin-event-list">
          {events.map((event, index) => <li key={`${event.createdAt}-${event.eventType}-${index}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{eventNames[event.eventType] || event.eventType}</span>
              <time className="admin-hint" dateTime={event.createdAt}>{formatDate(event.createdAt)}</time>
            </div>
            {event.upstreamStatus && <p className="admin-record-meta">{event.upstreamStatus}</p>}
            {event.providerRequestId && <p className="admin-record-meta">请求编号 {event.providerRequestId}</p>}
            {event.detail?.action && recoveryNames[event.detail.action] && <p className="admin-event-description">{recoveryNames[event.detail.action]}</p>}
            {event.detail?.reason && <p className="admin-event-description">{event.detail.reason}</p>}
            {event.detail?.evidence && <p className="admin-event-description">{event.detail.evidence}</p>}
          </li>)}
        </ol>}
      </section>
    </div>
  )
}

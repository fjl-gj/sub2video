import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Plus, Settings2 } from 'lucide-react'
import { toast } from 'sonner'
import { EmptyState, PageError, PageHeader } from '@/components/page-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { ADMIN_PAGE_SIZE, AdminPagination } from './admin-components'
import { Check, Choice, Field, SaveFooter, splitValues } from './form-controls'
import type { AdminCarrier, AdminCost, AdminMode, AdminModel, AdminOffering, AdminPage, AdminPolicy, AdminSupplier } from './contracts'
import { useVideoPricing, VideoCostPreview, videoUnit } from './video-pricing'

type Catalog = { carriers: AdminCarrier[]; models: AdminModel[] }
const multiImageWorkflowTemplates = [
  { code: 'minimax_h3_zm_u08', label: 'U08 多图参考（高速版）', name: 'H3 多图多音频生视频（高速版）', resolutions: '480P, 768P', ratios: '16:9, 9:16, 1:1' },
  { code: 'minimax_h3_zm_u24', label: 'U24 多图参考（升级画质）', name: 'H3 多图多音频生视频（升级画质）', resolutions: '480P, 768P', ratios: '16:9, 9:16, 1:1' },
  { code: 'minimax_h3_zm_u30', label: 'U30 多图参考（最高 960P）', name: 'H3 多图参考生视频（U30）', resolutions: '480P, 768P, 960P', ratios: '16:9, 9:16' },
]
function displayCost(value: number, currency: string) { return currency === 'CNY' ? videoUnit(value) : `${value} ${currency}` }

export function SupplierConfiguration({ supplier, onBack }: { supplier: AdminSupplier; onBack: () => void }) {
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<AdminOffering | 'new' | null>(null)
  const [costTarget, setCostTarget] = useState<AdminOffering | null>(null)
  const [policyTarget, setPolicyTarget] = useState<AdminOffering | null>(null)
  const [busy, setBusy] = useState(false)
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: ['admin', 'offerings', supplier.id, page], queryFn: () => api.get<AdminPage<AdminOffering>>('/admin/offerings', { supplierId: supplier.id, page, pageSize: ADMIN_PAGE_SIZE }) })
  const catalog = useQuery({ queryKey: ['admin', 'carriers'], queryFn: () => api.get<Catalog>('/admin/carriers') })
  const modes = useQuery({ queryKey: ['admin', 'modes'], queryFn: () => api.get<{ items: AdminMode[] }>('/admin/creation-modes') })
  const dataError = query.error || catalog.error || modes.error
  function saved() { setEdit(null); void queryClient.invalidateQueries({ queryKey: ['admin', 'offerings', supplier.id] }); void queryClient.invalidateQueries({ queryKey: ['admin', 'policies'] }) }
  return <section className='admin-page'><div><Button variant='ghost' size='sm' onClick={onBack}><ArrowLeft />全部供应商</Button></div><PageHeader title={supplier.name} actions={<Button onClick={() => setEdit('new')} disabled={!catalog.data || !modes.data}><Plus />新增执行配置</Button>} /><div className='admin-detail-top'><Badge variant='outline'>{supplier.enabled ? '供应商已启用' : '供应商已停用'}</Badge><Badge variant='outline'>{supplier.hasToken ? '凭据已配置' : '凭据待配置'}</Badge><span className='admin-hint'>{supplier.baseUrl || '使用默认服务地址'}</span></div>{dataError ? <PageError error={dataError} retry={() => { void query.refetch(); void catalog.refetch(); void modes.refetch() }} /> : query.isPending || catalog.isPending || modes.isPending ? <p role='status' className='admin-hint'>正在读取供应商配置…</p> : !query.data?.items?.length ? <EmptyState icon={Settings2} title='还没有执行配置' action={<Button variant='outline' onClick={() => setEdit('new')}>新增执行配置</Button>} /> : <div className='admin-panel'><Table><TableHeader><TableRow><TableHead>模型 / 执行配置</TableHead><TableHead>能力</TableHead><TableHead>状态</TableHead><TableHead className='text-end'>配置</TableHead></TableRow></TableHeader><TableBody>{query.data.items.map(item => <TableRow key={item.id}><TableCell className='py-4'><div className='admin-record-main'><p className='admin-record-title'>{item.name || item.modelName}</p><p className='admin-record-meta'>{item.carrierName} · {item.modelName} / {item.modeName}</p></div></TableCell><TableCell><div>{item.minDurationSec}–{item.maxDurationSec} 秒</div><p className='admin-record-meta'>{item.resolutions.join(' / ')} · {item.aspectRatios.join(' / ')}</p><p className='admin-record-meta'>参考图 {item.minImages}–{item.maxImages} 张{item.supportsGeneratedAudio ? ' · 支持自动音频' : ''}</p></TableCell><TableCell><Badge variant='outline'>{item.enabled ? '已启用' : '已停用'}</Badge><p className='admin-record-meta'>{item.healthStatus === 'healthy' ? '配置为可用' : item.healthStatus === 'unavailable' ? '异常' : '待核对'}</p></TableCell><TableCell><div className='flex flex-wrap justify-end gap-1'><Button size='sm' variant='ghost' aria-label={`编辑执行 ${item.name}`} onClick={() => setEdit(item)}>编辑</Button><Button size='sm' variant='ghost' aria-label={`采购成本 ${item.name}`} onClick={() => setCostTarget(item)}>采购成本</Button><Button size='sm' variant='ghost' aria-label={`客户端显示 ${item.name}`} onClick={() => setPolicyTarget(item)}>客户端显示</Button></div></TableCell></TableRow>)}</TableBody></Table></div>}{query.isSuccess && query.data.total > 0 && <AdminPagination page={page} total={query.data.total} disabled={query.isFetching} onChange={setPage} />}<p className='admin-hint'>可创作还需要模型已开放、能力匹配、有效成本、客户售价和可访问的交付存储。“配置为可用”是管理设置，不代表已完成供应商实测。</p>
    <Dialog open={!!edit} onOpenChange={open => { if (!open && !busy) setEdit(null) }}><DialogContent aria-describedby={undefined} className='admin-dialog-wide'><DialogHeader><DialogTitle>{edit === 'new' ? '新增执行配置' : '编辑执行配置'}</DialogTitle></DialogHeader>{edit && catalog.data && modes.data && <OfferingForm key={typeof edit === 'string' ? edit : edit.id} supplier={supplier} value={edit === 'new' ? null : edit} catalog={catalog.data} modes={modes.data.items} onSaved={saved} onBusyChange={setBusy} onCancel={() => setEdit(null)} />}</DialogContent></Dialog>
    <Dialog open={!!costTarget} onOpenChange={open => { if (!open && !busy) setCostTarget(null) }}><DialogContent className='admin-dialog-wide'><DialogHeader><DialogTitle>采购成本</DialogTitle><DialogDescription>{costTarget?.modelName} / {costTarget?.modeName}</DialogDescription></DialogHeader>{costTarget && <CostsPanel offering={costTarget} onBusyChange={setBusy} />}</DialogContent></Dialog>
    <Dialog open={!!policyTarget} onOpenChange={open => { if (!open && !busy) setPolicyTarget(null) }}><DialogContent className='admin-dialog'><DialogHeader><DialogTitle>客户端显示策略</DialogTitle><DialogDescription>同一模型与创作模式的显示策略由所有供应商共用。</DialogDescription></DialogHeader>{policyTarget && <PolicyPanel offering={policyTarget} onSaved={() => setPolicyTarget(null)} onBusyChange={setBusy} />}</DialogContent></Dialog>
  </section>
}

function OfferingForm({ supplier, value, catalog, modes, onSaved, onBusyChange, onCancel }: { supplier: AdminSupplier; value: AdminOffering | null; catalog: Catalog; modes: AdminMode[]; onSaved: () => void; onBusyChange: (busy: boolean) => void; onCancel: () => void }) {
  const [modelId, setModelId] = useState(value?.modelId ?? catalog.models[0]?.id ?? '')
  const [modeId, setModeId] = useState(value?.modeId ?? modes[0]?.id ?? '')
  const [name, setName] = useState(value?.name ?? '')
  const [workflow, setWorkflow] = useState(value?.workflowCode || value?.upstreamWorkflowId || '')
  const [minDuration, setMinDuration] = useState(String(value?.minDurationSec ?? 5))
  const [maxDuration, setMaxDuration] = useState(String(value?.maxDurationSec ?? 10))
  const [resolutions, setResolutions] = useState(value?.resolutions.join(', ') ?? '')
  const [ratios, setRatios] = useState(value?.aspectRatios.join(', ') ?? '16:9, 9:16')
  const [minImages, setMinImages] = useState(String(value?.minImages ?? 0))
  const [maxImages, setMaxImages] = useState(String(value?.maxImages ?? 0))
  const [priority, setPriority] = useState(String(value?.priority ?? 100))
  const [health, setHealth] = useState(value?.healthStatus ?? 'unknown')
  const [audio, setAudio] = useState(value?.supportsGeneratedAudio ?? false)
  const [enabled, setEnabled] = useState(value?.enabled ?? false)
  const [confirmed, setConfirmed] = useState(false)
  const unsupported = value?.executionType === 'api'
  const templates = !value && supplier.code === 'autodl' && catalog.models.find(item => item.id === modelId)?.code === 'h3' &&
    modes.find(item => item.id === modeId)?.code === 'multi_image_to_video' ? multiImageWorkflowTemplates : []
  function applyTemplate(code: string) {
    const template = templates.find(item => item.code === code)
    if (!template) return
    setName(template.name)
    setWorkflow(template.code)
    setMinDuration('1')
    setMaxDuration('15')
    setResolutions(template.resolutions)
    setRatios(template.ratios)
    setMinImages('1')
    setMaxImages('9')
    setAudio(true)
    setEnabled(false)
    setHealth('unknown')
    setConfirmed(false)
  }
  const mutation = useMutation({ mutationFn: async () => { const payload = { supplierId: supplier.id, modelId, modeId, name: name.trim(), executionType: 'workflow', apiModelCode: '', apiVersion: '', workflowCode: workflow.trim(), upstreamWorkflowId: workflow.trim(), adapterCode: value?.adapterCode || 'autodl_h3_v1', enabled, healthStatus: health, priority: Number(priority), minDurationSec: Number(minDuration), maxDurationSec: Number(maxDuration), resolutions: splitValues(resolutions), aspectRatios: splitValues(ratios), minImages: Number(minImages), maxImages: Number(maxImages), supportsGeneratedAudio: audio }; const result = value ? await api.patch<AdminOffering>(`/admin/offerings/${encodeURIComponent(value.id)}`, payload) : await api.post<AdminOffering>('/admin/offerings', payload); if (!result.id) throw new Error('未能确认保存结果，请重新读取配置。'); return result }, onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { toast.success('执行配置已保存'); onSaved() } })
  const valid = confirmed && !unsupported && modelId && modeId && splitValues(resolutions).length > 0 && splitValues(ratios).length > 0 && Number(maxDuration) >= Number(minDuration) && Number(maxImages) >= Number(minImages)
  function submit(event: FormEvent) { event.preventDefault(); if (valid && !mutation.isPending) mutation.mutate() }
  return <form className='admin-form' onSubmit={submit}>{unsupported && <p role='alert' className='admin-notice'>当前部署只开放已验证的工作流适配器。此 API 执行配置不在本界面变更。</p>}<div className='admin-form-grid'><Field label='执行名称' htmlFor='execution-name' full><Input id='execution-name' value={name} required onChange={event => setName(event.target.value)} /></Field><Choice id='execution-model' label='绑定模型' value={modelId} onChange={setModelId} disabled={!!value} choices={catalog.models.map(model => ({ value: model.id, label: `${catalog.carriers.find(carrier => carrier.id === model.carrierId)?.name || ''} / ${model.name}` }))} /><Choice id='execution-mode' label='创作模式' value={modeId} onChange={setModeId} disabled={!!value} choices={modes.map(mode => ({ value: mode.id, label: mode.name }))} />{templates.length > 0 && <div className='admin-field admin-field-full'><Choice id='execution-workflow-template' label='工作流模板' value={templates.some(item => item.code === workflow) ? workflow : ''} onChange={applyTemplate} disabled={mutation.isPending} choices={templates.map(item => ({ value: item.code, label: item.label }))} /><p className='admin-hint'>选择模板会填写工作流及能力并保持停用。保存后需核对采购成本，再启用和选择。</p></div>}<Field label='供应商工作流编码' htmlFor='execution-workflow' full><Input id='execution-workflow' value={workflow} required onChange={event => setWorkflow(event.target.value)} placeholder='供应商提供的实际工作流编码' /></Field><Field label='最小时长（秒）' htmlFor='execution-min-duration'><Input id='execution-min-duration' type='number' min='1' step='1' required value={minDuration} onChange={event => setMinDuration(event.target.value)} /></Field><Field label='最大时长（秒）' htmlFor='execution-max-duration'><Input id='execution-max-duration' type='number' min={minDuration} step='1' required value={maxDuration} onChange={event => setMaxDuration(event.target.value)} /></Field><Field label='分辨率' htmlFor='execution-resolutions' hint='按实际能力填写，用逗号分隔，例如 480P, 768P。'><Input id='execution-resolutions' value={resolutions} required onChange={event => setResolutions(event.target.value)} /></Field><Field label='画幅' htmlFor='execution-ratios'><Input id='execution-ratios' value={ratios} required onChange={event => setRatios(event.target.value)} /></Field><Field label='最少参考图' htmlFor='execution-min-images'><Input id='execution-min-images' type='number' min='0' max='100' step='1' required value={minImages} onChange={event => setMinImages(event.target.value)} /></Field><Field label='最多参考图' htmlFor='execution-max-images'><Input id='execution-max-images' type='number' min={minImages} max='100' step='1' required value={maxImages} onChange={event => setMaxImages(event.target.value)} /></Field><Field label='优先级' htmlFor='execution-priority' hint='同成本时按既有路由规则使用优先级。'><Input id='execution-priority' type='number' min='0' step='1' required value={priority} onChange={event => setPriority(event.target.value)} /></Field><Choice id='execution-health' label='可用性配置' value={health} onChange={setHealth} choices={[{ value: 'unknown', label: '待核对' }, { value: 'healthy', label: '配置为可用' }, { value: 'unavailable', label: '异常，不参与生成' }, { value: 'degraded', label: '降级，待核对' }]} /></div><div className='admin-inline-options'><Check label='支持自动音频' checked={audio} onChange={setAudio} /><Check label='启用执行配置' checked={enabled} onChange={setEnabled} /></div><Check label='我已核对供应商工作流与上述能力，保存仅影响之后的新任务' checked={confirmed} onChange={setConfirmed} /><SaveFooter busy={mutation.isPending} error={mutation.error} onCancel={onCancel} disabled={!valid} label='保存执行配置' /></form>
}

function CostsPanel({ offering, onBusyChange }: { offering: AdminOffering; onBusyChange: (busy: boolean) => void }) {
  const [editing, setEditing] = useState<AdminCost | 'new' | null>(null)
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: ['admin', 'costs', offering.id], queryFn: () => api.get<AdminPage<AdminCost>>('/admin/supplier-costs', { page: 1, pageSize: 100, executionIds: offering.executionId || offering.id }) })
  const pricing = useVideoPricing()
  if (query.isError) return <PageError error={query.error} retry={() => { void query.refetch() }} />
  if (!query.data) return <p role='status' className='admin-hint'>正在读取采购成本…</p>
  return <div className='admin-form'>
    {pricing.isError && <PageError error={pricing.error} retry={() => { void pricing.refetch() }} />}
    {editing ? <CostForm key={editing === 'new' ? 'new' : editing.id} offering={offering} cost={editing === 'new' ? null : editing} onBusyChange={onBusyChange} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void queryClient.invalidateQueries({ queryKey: ['admin', 'costs', offering.id] }) }} /> : <>
      <div className='flex justify-end'><Button variant='outline' onClick={() => setEditing('new')}><Plus />添加成本规则</Button></div>
      <div className='admin-panel'><Table><TableHeader><TableRow><TableHead>能力组合</TableHead><TableHead>高峰 / 低峰成本（每秒）</TableHead><TableHead>售价预览</TableHead><TableHead>状态</TableHead><TableHead className='text-end'>操作</TableHead></TableRow></TableHeader><TableBody>{query.data.items?.length ? query.data.items.map(cost => <TableRow key={cost.id}><TableCell>{cost.resolution} / {cost.generateAudio ? '自动音频' : '无自动音频'}</TableCell><TableCell>{displayCost(cost.peakPerSecond, cost.currency)} / {displayCost(cost.offpeakPerSecond, cost.currency)}</TableCell><TableCell><VideoCostPreview config={pricing.isError ? undefined : pricing.data} offering={offering} peak={cost.peakPerSecond} offpeak={cost.offpeakPerSecond} currency={cost.currency} /></TableCell><TableCell>{cost.status === 'active' ? '有效' : '停用'}</TableCell><TableCell className='text-end'><Button size='sm' variant='ghost' aria-label={`编辑成本 ${cost.resolution}`} onClick={() => setEditing(cost)}>编辑</Button></TableCell></TableRow>) : <TableRow><TableCell colSpan={5}>尚未配置采购成本。</TableCell></TableRow>}</TableBody></Table></div>
    </>}
  </div>
}

function CostForm({ offering, cost, onSaved, onCancel, onBusyChange }: { offering: AdminOffering; cost: AdminCost | null; onSaved: () => void; onCancel: () => void; onBusyChange: (busy: boolean) => void }) {
  const [resolution, setResolution] = useState(cost?.resolution ?? offering.resolutions[0] ?? '')
  const [audio, setAudio] = useState(cost?.generateAudio ?? false)
  const [peak, setPeak] = useState(cost ? String(cost.peakPerSecond) : '')
  const [offpeak, setOffpeak] = useState(cost ? String(cost.offpeakPerSecond) : '')
  const [status, setStatus] = useState(cost?.status ?? 'active')
  const currency = cost?.currency || 'CNY'
  const [confirmed, setConfirmed] = useState(false)
  const pricing = useVideoPricing()
  const mutation = useMutation({ mutationFn: async () => { const result = await api.put<AdminCost>('/admin/supplier-costs', { executionId: offering.executionId || offering.id, resolution, generateAudio: audio, peakPerSecond: Number(peak), offpeakPerSecond: Number(offpeak), currency, status }); if (!result.id) throw new Error('未能确认成本保存结果，请重新读取。'); return result }, onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { toast.success('采购成本已保存'); onSaved() } })
  function submit(event: FormEvent) { event.preventDefault(); if (confirmed && !mutation.isPending) mutation.mutate() }
  return <form className='admin-form' onSubmit={submit}><div className='admin-form-grid'><Choice id='cost-resolution' label='成本分辨率' value={resolution} onChange={setResolution} disabled={!!cost} choices={offering.resolutions.map(value => ({ value, label: value }))} /><Choice id='cost-status' label='成本状态' value={status} onChange={setStatus} choices={[{ value: 'active', label: '有效' }, { value: 'disabled', label: '停用' }]} /><Field label={`高峰成本（${currency === 'CNY' ? '元' : currency}/秒）`} htmlFor='cost-peak'><Input id='cost-peak' type='number' min='0' step='0.0001' required value={peak} onChange={event => setPeak(event.target.value)} /></Field><Field label={`低峰成本（${currency === 'CNY' ? '元' : currency}/秒）`} htmlFor='cost-offpeak'><Input id='cost-offpeak' type='number' min='0' step='0.0001' required value={offpeak} onChange={event => setOffpeak(event.target.value)} /></Field></div><VideoCostPreview config={pricing.isError ? undefined : pricing.data} offering={offering} peak={peak.trim() ? Number(peak) : undefined} offpeak={offpeak.trim() ? Number(offpeak) : undefined} currency={currency} />{currency !== 'CNY' && <p role='alert' className='admin-notice'>现有规则为 {currency}，当前生成计费仅支持 CNY。请先核对币种方案，本界面不会自动换算或覆盖币种。</p>}<Check label='自动音频成本组合' checked={audio} onChange={setAudio} disabled={!!cost || !offering.supportsGeneratedAudio} /><Check label='我已核对供应商结算成本，本次保存不修改已有任务快照' checked={confirmed} onChange={setConfirmed} /><SaveFooter busy={mutation.isPending} error={mutation.error} onCancel={onCancel} disabled={!confirmed || !resolution || !peak || !offpeak || currency !== 'CNY'} label='保存采购成本' /></form>
}

function PolicyPanel({ offering, onSaved, onBusyChange }: { offering: AdminOffering; onSaved: () => void; onBusyChange: (busy: boolean) => void }) {
  const query = useQuery({ queryKey: ['admin', 'policies'], queryFn: () => api.get<{ items: AdminPolicy[] }>('/admin/model-configurations') })
  if (query.isError) return <PageError error={query.error} retry={() => { void query.refetch() }} />
  if (!query.data) return <p role='status' className='admin-hint'>正在读取显示策略…</p>
  return <PolicyForm offering={offering} value={query.data.items.find(item => item.modelId === offering.modelId && item.workflowId === offering.modeId)} onSaved={onSaved} onBusyChange={onBusyChange} />
}

function PolicyForm({ offering, value, onSaved, onBusyChange }: { offering: AdminOffering; value?: AdminPolicy; onSaved: () => void; onBusyChange: (busy: boolean) => void }) {
  const queryClient = useQueryClient()
  const [enabled, setEnabled] = useState(value?.enabled ?? false)
  const [rank, setRank] = useState(String(value?.recommendationRank ?? 100))
  const [duration, setDuration] = useState(String(value?.defaultDuration ?? offering.minDurationSec))
  const [resolution, setResolution] = useState(value?.defaultResolution ?? offering.resolutions[0] ?? '')
  const [badge, setBadge] = useState(value?.displayBadge ?? '')
  const [confirmed, setConfirmed] = useState(false)
  const mutation = useMutation({ mutationFn: () => api.put('/admin/model-configurations', { modelId: offering.modelId, workflowId: offering.modeId, enabled, recommendationRank: Number(rank), displayBadge: badge.trim(), defaultDuration: Number(duration), defaultResolution: resolution }), onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { toast.success('客户端显示策略已保存'); void queryClient.invalidateQueries({ queryKey: ['admin', 'policies'] }); onSaved() } })
  function submit(event: FormEvent) { event.preventDefault(); if (confirmed && !mutation.isPending) mutation.mutate() }
  return <form className='admin-form' onSubmit={submit}><p className='admin-notice'>{offering.modelName} / {offering.modeName}。开放显示后仍需供给、成本、售价与存储就绪，才会出现在可创作目录。</p><Check label='向客户端开放这个模型与模式' checked={enabled} onChange={setEnabled} /><Field label='推荐排序' htmlFor='policy-rank'><Input id='policy-rank' type='number' min='0' step='1' required value={rank} onChange={event => setRank(event.target.value)} /></Field><Field label='默认时长（秒）' htmlFor='policy-duration'><Input id='policy-duration' type='number' min={offering.minDurationSec} max={offering.maxDurationSec} step='1' required value={duration} onChange={event => setDuration(event.target.value)} /></Field><Choice id='policy-resolution' label='默认分辨率' value={resolution} onChange={setResolution} choices={offering.resolutions.map(value => ({ value, label: value }))} /><Field label='显示标记' htmlFor='policy-badge'><Input id='policy-badge' value={badge} maxLength={30} onChange={event => setBadge(event.target.value)} placeholder='可留空' /></Field><Check label='我已确认此设置影响该模型与模式的全部供应商' checked={confirmed} onChange={setConfirmed} /><SaveFooter busy={mutation.isPending} error={mutation.error} disabled={!confirmed || !resolution} label='保存显示策略' /></form>
}

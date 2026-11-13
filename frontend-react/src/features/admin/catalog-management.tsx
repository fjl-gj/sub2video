import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api } from '@/lib/api'
import { ADMIN_PAGE_SIZE, AdminPagination, formatMoney } from './admin-components'
import { Check, Choice, Field, SaveFooter } from './form-controls'
import { StorageSettingsPanel } from './storage-settings'
import { useVideoPricing } from './video-pricing'
import { ImageConfigurationPanel } from './image-configuration'
import type { AdminCarrier, AdminMode, AdminModel, AdminPage, AdminPrice } from './contracts'

export function PlatformConfiguration({ open, onOpenChange, initialTab = 'models' }: { open: boolean; onOpenChange: (open: boolean) => void; initialTab?: 'models' | 'pricing' | 'storage' | 'images' }) {
  const [busy, setBusy] = useState(false)
  const [panelTitle, setPanelTitle] = useState<string | null>(null)
  return <Dialog open={open} onOpenChange={value => { if (!busy) { if (!value) setPanelTitle(null); onOpenChange(value) } }}><DialogContent aria-describedby={undefined} className={panelTitle ? 'admin-dialog' : 'admin-dialog-wide'}><DialogHeader><DialogTitle>{panelTitle || '平台生成配置'}</DialogTitle></DialogHeader>{open && <Tabs defaultValue={initialTab}>{!panelTitle && <TabsList className='admin-tab-list'><TabsTrigger disabled={busy} value='models'>模型目录</TabsTrigger><TabsTrigger disabled={busy} value='pricing'>模式与售价</TabsTrigger><TabsTrigger disabled={busy} value='storage'>交付存储</TabsTrigger><TabsTrigger disabled={busy} value='images'>图片生成</TabsTrigger></TabsList>}<TabsContent value='models' className='admin-tab-content'><CatalogPanel onBusyChange={setBusy} onTitleChange={setPanelTitle} /></TabsContent><TabsContent value='pricing' className='admin-tab-content'><PricingPanel onBusyChange={setBusy} onTitleChange={setPanelTitle} /></TabsContent><TabsContent value='storage' className='admin-tab-content'><StorageSettingsPanel onBusyChange={setBusy} /></TabsContent><TabsContent value='images' className='admin-tab-content'><ImageConfigurationPanel onBusyChange={setBusy} onTitleChange={setPanelTitle} /></TabsContent></Tabs>}</DialogContent></Dialog>
}

function CatalogPanel({ onBusyChange, onTitleChange }: { onBusyChange: (busy: boolean) => void; onTitleChange: (title: string | null) => void }) {
  const client = useQueryClient()
  const [editor, setEditor] = useState<{ kind: 'carrier' | 'model'; value: AdminCarrier | AdminModel | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const query = useQuery({ queryKey: ['admin', 'carriers'], queryFn: () => api.get<{ carriers: AdminCarrier[]; models: AdminModel[] }>('/admin/carriers') })
  function setSaving(value: boolean) { setBusy(value); onBusyChange(value) }
  if (query.isError) return <PageError error={query.error} retry={() => { void query.refetch() }} />
  if (!query.data) return <p role='status' className='admin-hint'>正在读取模型目录…</p>
  function openEditor(kind: 'carrier' | 'model', value: AdminCarrier | AdminModel | null) { setEditor({ kind, value }); onTitleChange(`${value ? '编辑' : '添加'}${kind === 'carrier' ? '承运商' : '模型'}`) }
  function closeEditor() { setEditor(null); onTitleChange(null) }
  if (editor) return <div className='admin-form'><div><Button variant='ghost' size='sm' disabled={busy} onClick={closeEditor}>返回模型目录</Button></div><CatalogForm key={`${editor.kind}-${editor.value?.id || 'new'}`} kind={editor.kind} value={editor.value} carriers={query.data.carriers} onBusyChange={setSaving} onCancel={closeEditor} onSaved={() => { closeEditor(); void client.invalidateQueries({ queryKey: ['admin', 'carriers'] }) }} /></div>
  return <div className='admin-form'><div className='flex flex-wrap items-center justify-between gap-3'><div><h2 className='admin-section-title'>模型目录</h2></div><div className='flex flex-wrap gap-2'><Button variant='outline' size='sm' onClick={() => openEditor('carrier', null)}>添加承运商</Button><Button size='sm' onClick={() => openEditor('model', null)} disabled={!query.data.carriers.length}><Plus />添加模型</Button></div></div><div className='admin-panel'><Table><TableHeader><TableRow><TableHead>承运商</TableHead><TableHead>标识</TableHead><TableHead>状态</TableHead><TableHead className='text-end'>操作</TableHead></TableRow></TableHeader><TableBody>{query.data.carriers.map(carrier => <TableRow key={carrier.id}><TableCell>{carrier.name}</TableCell><TableCell className='text-muted-foreground'>{carrier.code}</TableCell><TableCell>{carrier.enabled ? '启用' : '停用'}</TableCell><TableCell className='text-end'><Button size='sm' variant='ghost' aria-label={`编辑承运商 ${carrier.name}`} onClick={() => openEditor('carrier', carrier)}>编辑</Button></TableCell></TableRow>)}{!query.data.carriers.length && <TableRow><TableCell colSpan={4}>还没有承运商。</TableCell></TableRow>}</TableBody></Table></div><div className='admin-panel'><Table><TableHeader><TableRow><TableHead>模型</TableHead><TableHead>所属承运商</TableHead><TableHead>状态</TableHead><TableHead className='text-end'>操作</TableHead></TableRow></TableHeader><TableBody>{query.data.models.map(model => <TableRow key={model.id}><TableCell><p>{model.name}</p><p className='admin-record-meta'>{model.code}</p></TableCell><TableCell>{query.data.carriers.find(carrier => carrier.id === model.carrierId)?.name || '—'}</TableCell><TableCell><Badge variant='outline'>{model.enabled ? '启用' : '停用'}</Badge></TableCell><TableCell className='text-end'><Button size='sm' variant='ghost' aria-label={`编辑模型 ${model.name}`} onClick={() => openEditor('model', model)}>编辑</Button></TableCell></TableRow>)}{!query.data.models.length && <TableRow><TableCell colSpan={4}>还没有模型。</TableCell></TableRow>}</TableBody></Table></div></div>
}

function CatalogForm({ kind, value, carriers, onSaved, onCancel, onBusyChange }: { kind: 'carrier' | 'model'; value: AdminCarrier | AdminModel | null; carriers: AdminCarrier[]; onSaved: () => void; onCancel: () => void; onBusyChange: (busy: boolean) => void }) {
  const [name, setName] = useState(value?.name || '')
  const [code, setCode] = useState(value?.code || '')
  const [description, setDescription] = useState(value?.description || '')
  const [carrierId, setCarrierId] = useState(value && 'carrierId' in value ? value.carrierId : carriers[0]?.id || '')
  const [enabled, setEnabled] = useState(value?.enabled ?? true)
  const mutation = useMutation({ mutationFn: async () => { const path = kind === 'carrier' ? '/admin/carriers' : '/admin/models'; const result = value ? await api.patch<AdminCarrier | AdminModel>(`${path}/${encodeURIComponent(value.id)}`, { name: name.trim(), description: description.trim(), enabled }) : await api.post<AdminCarrier | AdminModel>(path, { name: name.trim(), code: code.trim(), description: description.trim(), ...(kind === 'model' ? { carrierId } : {}) }); if (!result.id) throw new Error('未能确认目录保存结果，请重新读取。'); return result }, onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { toast.success('模型目录已更新'); onSaved() } })
  function submit(event: FormEvent) { event.preventDefault(); if (!mutation.isPending) mutation.mutate() }
  return <form className='admin-form' onSubmit={submit}><Field label={kind === 'carrier' ? '承运商名称' : '模型名称'} htmlFor='catalog-name'><Input id='catalog-name' value={name} required onChange={event => setName(event.target.value)} /></Field><Field label='目录标识' htmlFor='catalog-code'><Input id='catalog-code' value={code} required disabled={!!value} onChange={event => setCode(event.target.value)} /></Field>{kind === 'model' && <Choice id='catalog-carrier' label='所属承运商' value={carrierId} onChange={setCarrierId} disabled={!!value} choices={carriers.map(item => ({ value: item.id, label: item.name }))} />}<Field label='说明' htmlFor='catalog-description'><Textarea id='catalog-description' value={description} onChange={event => setDescription(event.target.value)} rows={3} /></Field>{value && <Check label='启用目录记录' checked={enabled} onChange={setEnabled} />}<SaveFooter busy={mutation.isPending} error={mutation.error} onCancel={onCancel} label='保存目录记录' /></form>
}

function PricingPanel({ onBusyChange, onTitleChange }: { onBusyChange: (busy: boolean) => void; onTitleChange: (title: string | null) => void }) {
  const [page, setPage] = useState(1)
  const [editor, setEditor] = useState<AdminPrice | 'new' | null>(null)
  const [mode, setMode] = useState<AdminMode | null>(null)
  const [busy, setBusy] = useState(false)
  const client = useQueryClient()
  const modes = useQuery({ queryKey: ['admin', 'modes'], queryFn: () => api.get<{ items: AdminMode[] }>('/admin/creation-modes') })
  const prices = useQuery({ queryKey: ['admin', 'retail-prices', page], queryFn: () => api.get<AdminPage<AdminPrice>>('/admin/retail-pricing', { page, pageSize: ADMIN_PAGE_SIZE }) })
  const pricing = useVideoPricing()
  function setSaving(value: boolean) { setBusy(value); onBusyChange(value) }
  if (modes.isError || prices.isError || pricing.isError) return <PageError error={modes.error || prices.error || pricing.error} retry={() => { void modes.refetch(); void prices.refetch(); void pricing.refetch() }} />
  if (!modes.data || !prices.data || !pricing.data) return <p role='status' className='admin-hint'>正在读取模式与售价…</p>
  const dynamic = pricing.data.enabled
  function closeEditor() { setMode(null); setEditor(null); onTitleChange(null) }
  function saved() { closeEditor(); void client.invalidateQueries({ queryKey: ['admin', 'modes'] }); void client.invalidateQueries({ queryKey: ['admin', 'retail-prices'] }) }
  if (mode || editor && !dynamic) return <div className='admin-form'><div><Button variant='ghost' size='sm' disabled={busy} onClick={closeEditor}>返回模式与售价</Button></div>{mode ? <ModeForm key={mode.id} mode={mode} onBusyChange={setSaving} onSaved={saved} /> : editor && <PriceForm key={editor === 'new' ? editor : editor.id} price={editor === 'new' ? null : editor} modes={modes.data.items} onBusyChange={setSaving} onSaved={saved} />}</div>
  return <div className='admin-form'><div><h2 className='admin-section-title'>创作模式</h2></div><div className='admin-panel'><Table><TableHeader><TableRow><TableHead>模式</TableHead><TableHead>状态</TableHead><TableHead className='text-end'>操作</TableHead></TableRow></TableHeader><TableBody>{modes.data.items.map(item => <TableRow key={item.id}><TableCell>{item.name}</TableCell><TableCell>{item.status === 'published' ? '已开放' : '未开放'}</TableCell><TableCell className='text-end'><Button variant='ghost' size='sm' aria-label={`调整模式 ${item.name}`} onClick={() => { setMode(item); onTitleChange('调整创作模式') }}>调整开放状态</Button></TableCell></TableRow>)}</TableBody></Table></div><div className='flex flex-wrap items-center justify-between gap-3'><div><h2 className='admin-section-title'>{dynamic ? '历史客户售价' : '客户售价'}</h2><p className='admin-hint'>{dynamic ? '已启用视频定价，以下手填规则仅供历史核对。' : '同一模式与能力组合的售价由全部模型共用。'}</p></div>{!dynamic && <Button variant='outline' size='sm' onClick={() => { setEditor('new'); onTitleChange('添加客户售价') }}><Plus />添加售价</Button>}</div><div className='admin-panel'><Table><TableHeader><TableRow><TableHead>模式 / 能力</TableHead><TableHead>单价（元/秒）</TableHead><TableHead>状态</TableHead><TableHead className='text-end'>操作</TableHead></TableRow></TableHeader><TableBody>{prices.data.items?.length ? prices.data.items.map(price => <TableRow key={price.id}><TableCell><p>{price.modeName}</p><p className='admin-record-meta'>{price.resolution} / {price.generateAudio ? '自动音频' : '无自动音频'}</p></TableCell><TableCell>{formatMoney(price.pricePerSecond)}</TableCell><TableCell>{price.status === 'active' ? dynamic ? '原有效' : '有效' : dynamic ? '原停用' : '停用'}</TableCell><TableCell className='text-end'>{dynamic ? <span className='admin-hint'>历史规则</span> : <Button size='sm' variant='ghost' aria-label={`编辑售价 ${price.modeName} ${price.resolution}`} onClick={() => { setEditor(price); onTitleChange('编辑客户售价') }}>编辑</Button>}</TableCell></TableRow>) : <TableRow><TableCell colSpan={4}>还没有客户售价。</TableCell></TableRow>}</TableBody></Table></div>{prices.data.total > 0 && <AdminPagination page={page} total={prices.data.total} onChange={setPage} disabled={prices.isFetching} />}</div>
}

function ModeForm({ mode, onSaved, onBusyChange }: { mode: AdminMode; onSaved: () => void; onBusyChange: (busy: boolean) => void }) {
  const [status, setStatus] = useState(mode.status)
  const [confirmed, setConfirmed] = useState(false)
  const mutation = useMutation({ mutationFn: () => api.patch(`/admin/creation-modes/${encodeURIComponent(mode.id)}`, { status }), onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { toast.success('创作模式已更新'); onSaved() } })
  return <form className='admin-form' onSubmit={event => { event.preventDefault(); if (confirmed && !mutation.isPending) mutation.mutate() }}><p>{mode.name}</p><Choice id='mode-status' label='客户端开放状态' value={status} onChange={value => setStatus(value as AdminMode['status'])} choices={[{ value: 'published', label: '开放' }, { value: 'disabled', label: '停用' }]} /><Check label='我已确认该模式的设置会影响所有客户的新任务' checked={confirmed} onChange={setConfirmed} /><SaveFooter busy={mutation.isPending} error={mutation.error} disabled={!confirmed} label='保存开放状态' /></form>
}

function PriceForm({ price, modes, onSaved, onBusyChange }: { price: AdminPrice | null; modes: AdminMode[]; onSaved: () => void; onBusyChange: (busy: boolean) => void }) {
  const [modeId, setModeId] = useState(price?.modeId ?? modes[0]?.id ?? '')
  const [resolution, setResolution] = useState(price?.resolution ?? '')
  const [audio, setAudio] = useState(price?.generateAudio ?? false)
  const [amount, setAmount] = useState(price ? String(price.pricePerSecond) : '')
  const [name, setName] = useState(price?.name ?? '')
  const [status, setStatus] = useState(price?.status ?? 'active')
  const [confirmed, setConfirmed] = useState(false)
  const mutation = useMutation({ mutationFn: async () => { const result = await api.put<AdminPrice>('/admin/retail-pricing', { modeId, resolution: resolution.trim(), generateAudio: audio, name: name.trim(), pricePerSecond: Number(amount), status }); if (!result.id) throw new Error('未能确认售价保存结果，请重新读取。'); return result }, onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { toast.success('客户售价已保存'); onSaved() } })
  return <form className='admin-form' onSubmit={event => { event.preventDefault(); if (confirmed && amount && !mutation.isPending) mutation.mutate() }}><Choice id='price-mode' label='售价创作模式' value={modeId} onChange={setModeId} disabled={!!price} choices={modes.map(mode => ({ value: mode.id, label: mode.name }))} /><Field label='售价分辨率' htmlFor='price-resolution'><Input id='price-resolution' required disabled={!!price} value={resolution} onChange={event => setResolution(event.target.value)} placeholder='例如 768P' /></Field><Field label='对客单价（元/秒）' htmlFor='price-amount'><Input id='price-amount' type='number' min='0' step='0.0001' required value={amount} onChange={event => setAmount(event.target.value)} /></Field><Field label='售价说明' htmlFor='price-name'><Input id='price-name' value={name} onChange={event => setName(event.target.value)} /></Field><Choice id='price-status' label='售价状态' value={status} onChange={setStatus} choices={[{ value: 'active', label: '有效' }, { value: 'disabled', label: '停用' }]} /><Check label='自动音频售价组合' checked={audio} disabled={!!price} onChange={setAudio} /><Check label='我已核对售价，此价格影响该模式的所有模型和后续新任务' checked={confirmed} onChange={setConfirmed} /><SaveFooter busy={mutation.isPending} error={mutation.error} disabled={!confirmed || !amount || !modeId} label='保存客户售价' /></form>
}

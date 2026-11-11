import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, Pencil, Plus, Power, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { Check, Choice, Field, SaveFooter, splitValues } from './form-controls'
import type { ImageModelSettings, ImageSettings } from './contracts'

type Props = {
  onBusyChange: (busy: boolean) => void
  onTitleChange: (title: string | null) => void
}

function ImageModelActions({ model, disabled, onEdit, onToggle }: { model: ImageModelSettings; disabled: boolean; onEdit: () => void; onToggle: () => void }) {
  return <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" size="sm" variant="outline" disabled={disabled} aria-label={`图片模型 ${model.id} 的设置`}>设置<ChevronDown /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem className="max-md:min-h-11" onSelect={onEdit}><Pencil />编辑模型与售价</DropdownMenuItem><DropdownMenuItem className="max-md:min-h-11" onSelect={onToggle}><Power />{model.enabled ? '停用模型' : '启用模型'}</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
}

export function ImageConfigurationPanel({ onBusyChange, onTitleChange }: Props) {
  const query = useQuery({ queryKey: ['admin', 'image-settings'], queryFn: () => api.get<ImageSettings>('/admin/image-settings') })
  if (query.isError) return <PageError error={query.error} retry={() => { void query.refetch() }} />
  if (!query.data) return <p role="status" className="admin-hint">正在读取图片配置…</p>
  return <ImageSettingsForm key={query.data.revision} value={query.data} onBusyChange={onBusyChange} onTitleChange={onTitleChange} reload={() => { onTitleChange(null); void query.refetch() }} />
}

function ImageSettingsForm({ value, onBusyChange, onTitleChange, reload }: Props & { value: ImageSettings; reload: () => void }) {
  const client = useQueryClient()
  const [baseUrl, setBaseUrl] = useState(value.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [enabled, setEnabled] = useState(value.enabled)
  const [models, setModels] = useState(value.models)
  const [modelId, setModelId] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const requiresNewKey = value.apiKeyConfigured && baseUrl.trim().replace(/\/+$/, '') !== value.baseUrl.trim().replace(/\/+$/, '')
  const selected = models.find(model => model.id === modelId)
  const pricesValid = models.every(model => (!model.enabled || model.prices.length > 0) && model.prices.every(price =>
    price.pricePerImage > 0 && Number.isFinite(price.pricePerImage) && Math.abs(price.pricePerImage * 100 - Math.round(price.pricePerImage * 100)) < 0.00001 &&
    model.sizes.includes(price.size) && model.qualities.includes(price.quality)) &&
    new Set(model.prices.map(price => `${price.size}\0${price.quality}`)).size === model.prices.length)
  const valid = confirmed && pricesValid && (!requiresNewKey || apiKey.trim()) && (!enabled || (baseUrl.trim() && (value.apiKeyConfigured || apiKey.trim()) && models.some(model => model.enabled && model.prices.length > 0)))
  const mutation = useMutation({
    mutationFn: () => api.put<ImageSettings>('/admin/image-settings', {
      revision: value.revision, enabled, baseUrl: baseUrl.trim(), models,
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    }),
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
    onSuccess: async () => {
      setApiKey('')
      onTitleChange(null)
      toast.success('图片配置已保存')
      await Promise.all([
        client.invalidateQueries({ queryKey: ['admin', 'image-settings'] }),
        client.invalidateQueries({ queryKey: ['image-catalog'] }),
      ])
    },
  })
  function editModel(id: string | null) {
    setModelId(id)
    onTitleChange(id ? '图片模型与售价' : null)
  }
  function changeModel(next: ImageModelSettings) {
    setConfirmed(false)
    setModels(previous => previous.map(model => model.id === next.id ? next : model))
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (valid && !mutation.isPending) mutation.mutate()
  }

  return <form className="admin-form" onSubmit={submit}>
    {selected ? <>
      <div><Button type="button" variant="ghost" size="sm" disabled={mutation.isPending} onClick={() => editModel(null)}><ArrowLeft />返回图片配置</Button></div>
      <ImageModelEditor key={selected.id} model={selected} disabled={mutation.isPending} onChange={changeModel} />
    </> : <>
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="admin-section-title">图片生成</h2><Button type="button" variant="outline" size="sm" disabled={mutation.isPending} onClick={reload}><RefreshCw />重新读取</Button></div>
      <Field label="Image API 地址" htmlFor="image-base-url"><Input id="image-base-url" type="url" value={baseUrl} placeholder="https://服务地址/v1" disabled={mutation.isPending} onChange={event => { setBaseUrl(event.target.value); setConfirmed(false) }} /></Field>
      <Field label="Image API 密钥" htmlFor="image-api-key" hint={requiresNewKey ? '接口地址已修改，请重新输入对应接口的密钥。' : value.apiKeyConfigured ? '已配置，留空保持。' : '尚未配置。'}><Input id="image-api-key" type="password" autoComplete="new-password" value={apiKey} disabled={mutation.isPending} placeholder={requiresNewKey ? '填写新接口的密钥' : value.apiKeyConfigured ? '留空保持现有密钥' : '填写服务端调用密钥'} onChange={event => { setApiKey(event.target.value); setConfirmed(false) }} /></Field>
      <Check label="开放客户端图片生成" checked={enabled} disabled={mutation.isPending} onChange={next => { setEnabled(next); setConfirmed(false) }} />
      <div className="admin-panel admin-image-model-table"><Table density="compact"><TableHeader><TableRow><TableHead>图片模型</TableHead><TableHead>状态</TableHead><TableHead>售价</TableHead><TableHead className="text-end">操作</TableHead></TableRow></TableHeader><TableBody>{models.map(model => <TableRow key={model.id}><TableCell className="admin-image-model-name"><p className="admin-record-title">{model.name}</p><p className="admin-record-meta">{model.id}</p></TableCell><TableCell>{model.enabled ? '启用' : '停用'}</TableCell><TableCell>{model.prices.length ? `${model.prices.length} 组` : '未设置'}</TableCell><TableCell className="text-end"><ImageModelActions model={model} disabled={mutation.isPending} onEdit={() => editModel(model.id)} onToggle={() => { changeModel({ ...model, enabled: !model.enabled }); editModel(model.id) }} /></TableCell></TableRow>)}</TableBody></Table></div>
      <div className="admin-panel admin-image-model-cards" role="list" aria-label="图片模型">{models.map(model => <div className="admin-image-model-row" key={model.id} role="listitem"><div className="admin-image-model-name"><p className="admin-record-title">{model.name}</p><p className="admin-record-meta">{model.id}</p><div className="admin-image-model-meta"><span>{model.enabled ? '启用' : '停用'}</span><span>{model.prices.length ? `${model.prices.length} 组售价` : '售价未设置'}</span></div></div><ImageModelActions model={model} disabled={mutation.isPending} onEdit={() => editModel(model.id)} onToggle={() => { changeModel({ ...model, enabled: !model.enabled }); editModel(model.id) }} /></div>)}</div>
    </>}
    {enabled && (!baseUrl.trim() || (!value.apiKeyConfigured && !apiKey.trim())) && <p className="admin-form-error" role="alert">开放图片生成前，请配置 API 地址与密钥。</p>}
    {enabled && !models.some(model => model.enabled && model.prices.length > 0) && <p className="admin-form-error" role="alert">请启用至少一个已设置售价的图片模型。</p>}
    {!pricesValid && <p className="admin-form-error" role="alert">请为启用的模型设置售价。每个尺寸与质量组合仅保留一条，单价须大于零且精确到分。</p>}
    <Check label="我已核对接口与图片售价，保存后影响后续新任务" checked={confirmed} disabled={mutation.isPending} onChange={setConfirmed} />
    <SaveFooter busy={mutation.isPending} error={mutation.error} disabled={!valid} label="保存图片配置" />
  </form>
}

function ImageModelEditor({ model, disabled, onChange }: { model: ImageModelSettings; disabled: boolean; onChange: (model: ImageModelSettings) => void }) {
  const [sizes, setSizes] = useState(model.sizes.join(', '))
  const [qualities, setQualities] = useState(model.qualities.join(', '))
  function changePrice(index: number, patch: Partial<ImageModelSettings['prices'][number]>) {
    onChange({ ...model, prices: model.prices.map((price, current) => current === index ? { ...price, ...patch } : price) })
  }
  return <fieldset className="admin-form admin-image-model-fields" disabled={disabled}>
    <div><h2 className="admin-section-title">{model.name}</h2><p className="admin-record-meta">{model.id}</p></div>
    <Check label="启用此图片模型" checked={model.enabled} onChange={enabled => onChange({ ...model, enabled })} />
    <Check label="开放参考图编辑" checked={model.supportsReference} onChange={supportsReference => onChange({ ...model, supportsReference })} />
    <Field label="支持的图片尺寸" htmlFor="image-model-sizes" hint="使用上游已验证的尺寸，多个值以逗号分隔。"><Input id="image-model-sizes" value={sizes} onChange={event => { setSizes(event.target.value); onChange({ ...model, sizes: splitValues(event.target.value) }) }} /></Field>
    <Field label="支持的图片质量" htmlFor="image-model-qualities"><Input id="image-model-qualities" value={qualities} onChange={event => { setQualities(event.target.value); onChange({ ...model, qualities: splitValues(event.target.value) }) }} /></Field>
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="admin-section-title">客户售价</h2><Button type="button" size="sm" variant="outline" disabled={!model.sizes.length || !model.qualities.length} onClick={() => onChange({ ...model, prices: [...model.prices, { size: model.sizes[0], quality: model.qualities[0], pricePerImage: 0 }] })}><Plus />添加图片售价</Button></div>
    {model.prices.length ? <div className="admin-panel">{model.prices.map((price, index) => <div className="admin-image-price-row" key={index} role="group" aria-label={`图片售价 ${index + 1}`}>
      <Choice id={`image-price-size-${index}`} label={`售价 ${index + 1} 尺寸`} value={price.size} onChange={size => changePrice(index, { size })} choices={[...new Set([...model.sizes, price.size])].filter(Boolean).map(size => ({ value: size, label: size }))} />
      <Choice id={`image-price-quality-${index}`} label={`售价 ${index + 1} 质量`} value={price.quality} onChange={quality => changePrice(index, { quality })} choices={[...new Set([...model.qualities, price.quality])].filter(Boolean).map(quality => ({ value: quality, label: quality }))} />
      <Field label={`售价 ${index + 1} 单价（元／张）`} htmlFor={`image-price-amount-${index}`}><Input id={`image-price-amount-${index}`} type="number" min="0.01" step="0.01" required value={price.pricePerImage || ''} onChange={event => changePrice(index, { pricePerImage: Number(event.target.value) })} /></Field>
      <Button type="button" variant="ghost" size="icon" aria-label={`移除图片售价 ${index + 1}`} onClick={() => onChange({ ...model, prices: model.prices.filter((_, current) => current !== index) })}><Trash2 /></Button>
    </div>)}</div> : <p className="admin-hint">尚未设置图片售价。</p>}
  </fieldset>
}

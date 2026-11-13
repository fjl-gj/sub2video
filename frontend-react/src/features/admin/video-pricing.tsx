import { useState, type FormEvent } from 'react'
import axios from 'axios'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Field, SaveFooter } from './form-controls'
import type { AdminCarrier, AdminModel, AdminOffering, AdminVideoPricing } from './contracts'

const pricingKey = ['admin', 'video-pricing'] as const
const multiplierError = '倍率须为1–100，最多4位小数。'
function multiplier(value: string) {
  const raw = value.trim()
  if (!/^\d+(?:\.\d{1,4})?$/.test(raw)) return null
  const number = Number(raw)
  return Number.isFinite(number) && number >= 1 && number <= 100 ? number : null
}
function checked(value: AdminVideoPricing) {
  if (!value || !Number.isInteger(value.revision) || value.revision < 0 || typeof value.enabled !== 'boolean'
    || typeof value.defaultMultiplier !== 'number' || multiplier(String(value.defaultMultiplier)) === null || !Array.isArray(value.modelOverrides)) throw new Error('视频定价配置无效，请重新读取。')
  const ids = new Set<string>()
  for (const override of value.modelOverrides) {
    if (!override || typeof override.modelId !== 'string' || !override.modelId.trim() || ids.has(override.modelId)
      || typeof override.multiplier !== 'number' || multiplier(String(override.multiplier)) === null) throw new Error('视频模型倍率配置无效，请重新读取。')
    ids.add(override.modelId)
  }
  return value
}
function sameSettings(left: AdminVideoPricing, right: AdminVideoPricing) {
  const overrides = (value: AdminVideoPricing) => value.modelOverrides.map(item => [item.modelId, item.multiplier] as const).sort(([a], [b]) => a.localeCompare(b))
  return left.enabled === right.enabled && left.defaultMultiplier === right.defaultMultiplier && JSON.stringify(overrides(left)) === JSON.stringify(overrides(right))
}
export function useVideoPricing() {
  return useQuery({ queryKey: pricingKey, queryFn: async () => checked(await api.get<AdminVideoPricing>('/admin/video-pricing')), retry: false })
}
export function videoMultiplier(value: AdminVideoPricing, modelId: string) {
  const override = value.modelOverrides.find(item => item.modelId === modelId)
  return { value: override?.multiplier ?? value.defaultMultiplier, overridden: !!override }
}
export function videoUnit(value: number) { return `¥${value.toFixed(4)}` }
function fixedAmount(value: bigint, digits: number) {
  const scale = 10n ** BigInt(digits)
  return `¥${value / scale}.${(value % scale).toString().padStart(digits, '0')}`
}
function sampleSeconds(offering: AdminOffering) {
  return Math.min(offering.maxDurationSec || 5, Math.max(offering.minDurationSec || 1, 5))
}
export function VideoCostPreview({ config, offering, peak, offpeak, currency }: { config?: AdminVideoPricing; offering: AdminOffering; peak?: number; offpeak?: number; currency: string }) {
  if (!config) return <span className='admin-hint'>视频定价暂不可预览</span>
  const effective = videoMultiplier(config, offering.modelId)
  const valid = peak !== undefined && offpeak !== undefined && Number.isSafeInteger(Math.round(peak * 10000)) && Number.isSafeInteger(Math.round(offpeak * 10000)) && peak >= 0 && offpeak >= 0 && currency === 'CNY'
  const roundedUnit = (cost: number) => (BigInt(Math.round(cost * 10000)) * BigInt(Math.round(effective.value * 10000)) + 5000n) / 10000n
  const high = valid ? roundedUnit(peak) : 0n, low = valid ? roundedUnit(offpeak) : 0n
  const seconds = sampleSeconds(offering)
  const total = (unit: bigint) => fixedAmount((unit * BigInt(seconds) + 50n) / 100n, 2)
  return <div className='admin-video-cost-preview'>
    <p>{effective.overridden ? '模型覆盖' : '继承默认'} {effective.value}×{!config.enabled && ' · 未启用，仅预览'}</p>
    {valid ? <><p>高峰 {fixedAmount(high, 4)}/秒 · 低峰 {fixedAmount(low, 4)}/秒</p><p className='admin-hint'>{seconds}秒示例：高峰 {total(high)} · 低峰 {total(low)}</p></> : <p className='admin-hint'>{currency !== 'CNY' ? '仅支持CNY成本预览' : '填写成本后显示售价预览'}</p>}
  </div>
}

export function VideoPricingDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }}><DialogContent className='admin-dialog'><DialogHeader><DialogTitle>视频定价</DialogTitle><DialogDescription>售价＝采购成本×倍率。模型留空时继承默认倍率。</DialogDescription></DialogHeader>{open && <VideoPricingPanel onBusyChange={setBusy} onSaved={() => onOpenChange(false)} />}</DialogContent></Dialog>
}
function VideoPricingPanel({ onBusyChange, onSaved }: { onBusyChange: (busy: boolean) => void; onSaved: () => void }) {
  const pricing = useVideoPricing()
  const catalog = useQuery({ queryKey: ['admin', 'carriers'], queryFn: () => api.get<{ carriers: AdminCarrier[]; models: AdminModel[] }>('/admin/carriers') })
  if ((!pricing.data && pricing.isError) || (!catalog.data && catalog.isError)) return <PageError error={pricing.error || catalog.error} retry={() => { void pricing.refetch(); void catalog.refetch() }} />
  if (!pricing.data || !catalog.data) return <p role='status' className='admin-hint'>正在读取视频定价…</p>
  const models = [...new Map(catalog.data.models.map(model => [model.id, model])).values()]
  async function reload() {
    const [next, directory] = await Promise.all([pricing.refetch(), catalog.refetch()])
    if (next.error || directory.error || !next.data) throw next.error || directory.error || new Error('视频定价读取失败')
    return next.data
  }
  return <VideoPricingForm initial={pricing.data} models={models} carriers={catalog.data.carriers} reload={reload} onBusyChange={onBusyChange} onSaved={onSaved} />
}
function VideoPricingForm({ initial, models, carriers, reload, onBusyChange, onSaved }: { initial: AdminVideoPricing; models: AdminModel[]; carriers: AdminCarrier[]; reload: () => Promise<AdminVideoPricing>; onBusyChange: (busy: boolean) => void; onSaved: () => void }) {
  const client = useQueryClient()
  const [revision, setRevision] = useState(initial.revision)
  const [enabled, setEnabled] = useState(initial.enabled)
  const [activationLocked, setActivationLocked] = useState(initial.enabled)
  const [defaultValue, setDefaultValue] = useState(String(initial.defaultMultiplier))
  const [overrides, setOverrides] = useState<Record<string, string>>(() => Object.fromEntries(initial.modelOverrides.map(item => [item.modelId, String(item.multiplier)])))
  const [conflict, setConflict] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [readError, setReadError] = useState<unknown>(null)
  const defaultMultiplier = multiplier(defaultValue)
  const unknown = Object.keys(overrides).some(id => overrides[id].trim() && !models.some(model => model.id === id))
  const valid = defaultMultiplier !== null && !unknown && Object.values(overrides).every(value => !value.trim() || multiplier(value) !== null)
  const mutation = useMutation({
    mutationFn: async (payload: AdminVideoPricing) => {
      const result = checked(await api.put<AdminVideoPricing>('/admin/video-pricing', payload))
      if (result.revision <= payload.revision || !sameSettings(result, payload)) throw new Error('未能确认视频定价已保存，请重新读取后核对。')
      return result
    },
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
    onError: error => { if (axios.isAxiosError(error) && error.response?.status === 409) setConflict(true) },
    onSuccess: result => {
      client.setQueryData(pricingKey, result)
      void client.invalidateQueries({ queryKey: ['creation-catalog'] })
      void client.invalidateQueries({ queryKey: ['creation-options'] })
      toast.success('视频定价已保存')
      onSaved()
    },
  })
  const busy = mutation.isPending || reloading
  const activePricing = activationLocked || initial.enabled
  async function readLatest() {
    if (busy) return
    setReloading(true); setReadError(null); onBusyChange(true)
    try {
      const next = await reload()
      setRevision(next.revision); setEnabled(next.enabled); setActivationLocked(next.enabled); setDefaultValue(String(next.defaultMultiplier))
      setOverrides(Object.fromEntries(next.modelOverrides.map(item => [item.modelId, String(item.multiplier)])))
      setConflict(false); mutation.reset()
    } catch (error) { setReadError(error) }
    finally { setReloading(false); onBusyChange(false) }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || busy || conflict || defaultMultiplier === null) return
    mutation.mutate({ revision, enabled: activePricing || enabled, defaultMultiplier, modelOverrides: models.flatMap(model => overrides[model.id]?.trim() ? [{ modelId: model.id, multiplier: multiplier(overrides[model.id])! }] : []) })
  }
  return <form className='admin-form' onSubmit={submit}>
    <fieldset disabled={busy || conflict} className='admin-form min-w-0'>
      {activePricing ? <div><Badge variant='secondary'>成本倍率定价已启用</Badge></div> : <div className='flex min-h-11 items-center justify-between gap-4'><Label htmlFor='video-pricing-enabled'>启用成本倍率定价</Label><Switch id='video-pricing-enabled' checked={enabled} onCheckedChange={setEnabled} /></div>}
      <Field label='默认倍率' htmlFor='video-default-multiplier' hint='1–100，最多4位小数。'><Input id='video-default-multiplier' type='number' min='1' max='100' step='0.0001' required aria-invalid={defaultMultiplier === null} value={defaultValue} onChange={event => setDefaultValue(event.target.value)} />{defaultMultiplier === null && <p role='alert' className='admin-form-error'>{multiplierError}</p>}</Field>
      <section aria-label='视频模型倍率'><h2 className='admin-section-title'>模型倍率</h2><div className='admin-video-models'>{models.map(model => {
        const raw = overrides[model.id] || '', own = raw.trim() ? multiplier(raw) : null
        const invalid = !!raw.trim() && own === null
        return <div className='admin-video-model' key={model.id}><div><p className='admin-record-title'>{model.name}</p><p className='admin-hint'>{carriers.find(carrier => carrier.id === model.carrierId)?.name || model.code}</p></div><div className='admin-field'><Label className='sr-only' htmlFor={`video-model-${model.id}`}>{model.name} 模型倍率</Label><div className='flex min-w-0 items-center gap-2'><Input id={`video-model-${model.id}`} type='number' min='1' max='100' step='0.0001' aria-invalid={invalid} placeholder='留空继承' value={raw} onChange={event => setOverrides(previous => ({ ...previous, [model.id]: event.target.value }))} />{!!raw && <Button type='button' variant='ghost' size='sm' aria-label={`清空 ${model.name} 的模型覆盖`} onClick={() => setOverrides(previous => ({ ...previous, [model.id]: '' }))}>清空</Button>}</div><p className='admin-hint'>{invalid ? '待修正' : own !== null ? `模型覆盖 ${own}×` : defaultMultiplier !== null ? `继承默认 ${defaultMultiplier}×` : '默认倍率待修正'}</p>{invalid && <p role='alert' className='admin-form-error'>{multiplierError}</p>}</div></div>
      })}</div></section>
    </fieldset>
    {unknown && <p role='alert' className='admin-form-error'>存在未找到的模型覆盖，请重新读取配置。</p>}
    {conflict && <p role='alert' className='admin-form-error'>配置已被其他管理员更新，请重新读取后保存。</p>}
    {!!readError && <p role='alert' className='admin-form-error'>{errorMessage(readError, '读取失败，请重试。')}</p>}
    <div><Button type='button' variant='outline' size='sm' disabled={busy} onClick={() => { void readLatest() }}>{reloading ? '正在读取…' : '重新读取'}</Button></div>
    <SaveFooter busy={busy} error={conflict ? null : mutation.error} disabled={!valid || conflict} label='保存视频定价' />
  </form>
}

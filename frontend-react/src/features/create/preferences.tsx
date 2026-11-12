import { useState, type ChangeEvent, type KeyboardEvent, type SyntheticEvent } from 'react'
import { ChevronDown, Music2, SlidersHorizontal, WandSparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import type { Catalog, Draft, Options } from './types'

type Props = {
  catalog?: Catalog
  models: Catalog['models']
  modelId?: string
  settings?: Options
  duration: number
  resolution: string
  ratio: string
  generateAudio: boolean
  audioName?: string
  disabled: boolean
  parametersReady: boolean
  parametersPending: boolean
  update: (patch: Partial<Draft>) => void
  onAudioChange: (event: ChangeEvent<HTMLInputElement>) => void
}

export function CreationPreferences({ catalog, models, modelId, settings, duration, resolution, ratio, generateAudio, audioName, disabled, parametersReady, parametersPending, update, onAudioChange }: Props) {
  const [open, setOpen] = useState(false)
  const selectedModel = models.find(item => item.id === modelId)
  const guard = (event: SyntheticEvent) => { if (!parametersReady) event.preventDefault() }
  const parameterTrigger = { 'aria-disabled': disabled || !parametersReady, onPointerDown: guard, onClick: guard, onKeyDown: (event: KeyboardEvent) => { if (['Enter', ' ', 'ArrowUp', 'ArrowDown'].includes(event.key)) guard(event) } }
  const changeParameter = (patch: Partial<Draft>) => { if (parametersReady) update(patch) }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="secondary" disabled={disabled} aria-label="创作偏好" title="选择模型、画幅、时长和音频">
        <SlidersHorizontal />
        <span className="creation-preference-model">{selectedModel?.name || '智能推荐'}</span>
        <span className="creation-preference-summary">{ratio || '画幅'} · {duration ? `${duration} 秒` : '时长'} · {resolution.toUpperCase() || '分辨率'}</span>
        <ChevronDown className="size-3" />
      </Button>
    </PopoverTrigger>
    <PopoverContent className="creation-preferences" align="end" side="bottom" sideOffset={10} collisionPadding={16} sticky="always" aria-label="创作偏好设置">
      <div className="creation-preferences-heading"><h2>创作偏好</h2><Button type="button" size="icon" variant="ghost" aria-label="收起创作偏好" onClick={() => setOpen(false)}><X /></Button></div>
      <div className="creation-preferences-body scroll-surface"><fieldset className="creation-preferences-fields" disabled={disabled}>
        <div className="creation-model-preference">
          <div className="creation-preference-label"><WandSparkles /><Label htmlFor="model">模型</Label></div>
          <Select value={modelId || 'auto'} onValueChange={value => update({ modelId: value === 'auto' ? '' : value })} disabled={disabled}>
            <SelectTrigger id="model" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="auto">智能推荐</SelectItem>{models.map(model => <SelectItem key={model.id} value={model.id}>{catalog?.carriers.find(carrier => carrier.id === model.carrierId)?.name} / {model.name}</SelectItem>)}</SelectContent>
          </Select>
          {selectedModel?.description && <p className="creation-model-description">{selectedModel.description}</p>}
        </div>
        <div className="creation-output-preferences" aria-busy={parametersPending}>
          {parametersPending && <span className="sr-only" role="status">正在更新模型参数</span>}
          <div className="creation-setting"><Label htmlFor="ratio">画面比例</Label><Select value={ratio} onValueChange={value => changeParameter({ ratio: value })} disabled={disabled}><SelectTrigger id="ratio" className="w-full" {...parameterTrigger}><SelectValue placeholder="选择画幅" /></SelectTrigger><SelectContent>{settings?.aspectRatios.map(value => <SelectItem key={value} value={value}>{value === '16:9' ? '16:9 · 横屏' : value === '9:16' ? '9:16 · 竖屏' : value === '1:1' ? '1:1 · 方形' : value}</SelectItem>)}</SelectContent></Select></div>
          <div className="creation-preference-pair">
            <div className="creation-setting"><Label htmlFor="duration">时长</Label><Select value={duration ? String(duration) : ''} onValueChange={value => changeParameter({ duration: Number(value) })} disabled={disabled}><SelectTrigger id="duration" className="w-full" {...parameterTrigger}><SelectValue placeholder="选择时长" /></SelectTrigger><SelectContent>{settings?.durations.map(value => <SelectItem key={value} value={String(value)}>{value} 秒</SelectItem>)}</SelectContent></Select></div>
            <div className="creation-setting"><Label htmlFor="resolution">分辨率</Label><Select value={resolution} onValueChange={value => changeParameter({ resolution: value })} disabled={disabled}><SelectTrigger id="resolution" className="w-full" {...parameterTrigger}><SelectValue placeholder="选择分辨率" /></SelectTrigger><SelectContent>{settings?.resolutions.map(value => <SelectItem key={value} value={value}>{value.toUpperCase()}</SelectItem>)}</SelectContent></Select></div>
          </div>
          <div className="creation-audio-row"><div><Music2 /><Label htmlFor="audio">自动生成音频</Label></div><Switch id="audio" checked={generateAudio} disabled={!settings?.supportsGeneratedAudio || disabled} aria-disabled={!parametersReady || !settings?.supportsGeneratedAudio || disabled} onClick={guard} onCheckedChange={value => changeParameter(value ? { generateAudio: true } : { generateAudio: false, audio: null })} /></div>
          {!settings?.supportsGeneratedAudio && <p className="creation-preference-tip">当前模式暂不支持自动音频。</p>}
          {generateAudio && <div className="creation-reference-audio"><Label htmlFor="reference-audio">参考音频（可选）</Label>{audioName ? <p className="creation-preference-tip">已引用：{audioName}</p> : <><input id="reference-audio" type="file" accept=".mp3,.wav,.flac" onChange={onAudioChange} className="creation-audio-file" disabled={disabled || !parametersReady} /><p className="creation-preference-tip">MP3、WAV 或 FLAC，最大 50 MB。</p></>}</div>}
        </div>
      </fieldset></div>
    </PopoverContent>
  </Popover>
}

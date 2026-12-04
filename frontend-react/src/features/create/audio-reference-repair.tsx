import { useRef, useState } from 'react'
import { Wrench } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { audioReferenceTokens, buildAudioReferenceRepairPreview, type AudioReferenceRepairTarget } from '@/lib/audio-reference-repair'
import { audioMentionError } from '@/lib/prompt-mentions'
import './audio-reference-repair.css'

type Props = {
  value: string
  contextKey: string
  audios: { number: number; name: string }[]
  capacity: number
  canGenerateAudio: boolean
  hasRoleBindings: boolean
  disabled: boolean
  onApply: (prompt: string) => void
}
type Choice = AudioReferenceRepairTarget | 'keep' | 'unresolved'
type Preview = ReturnType<typeof buildAudioReferenceRepairPreview>

export function AudioReferenceRepair({ value, contextKey, audios, capacity, canGenerateAudio, hasRoleBindings, disabled, onApply }: Props) {
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState('')
  const [fingerprint, setFingerprint] = useState('')
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [preview, setPreview] = useState<Preview | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const currentFingerprint = JSON.stringify([value, contextKey, audios, capacity, canGenerateAudio, hasRoleBindings])
  const stale = open && fingerprint !== currentFingerprint
  const references = audios.filter(audio => audio.number <= capacity)
  const tokens = audioReferenceTokens(source)
  const blocked = disabled || stale

  function loadCurrent() {
    setSource(value)
    setFingerprint(currentFingerprint)
    setPreview(null)
    setChoices(Object.fromEntries(audioReferenceTokens(value).map(token => [token.key,
      !token.removed && references.some(audio => audio.number === token.number) ? 'keep' : 'unresolved',
    ])))
  }
  function changeOpen(next: boolean) {
    if (next) {
      if (disabled) return
      loadCurrent()
    }
    setOpen(next)
  }
  function makePreview() {
    if (blocked) return
    const mapping: Record<string, AudioReferenceRepairTarget> = {}
    for (const [key, choice] of Object.entries(choices)) {
      if (choice !== 'keep' && choice !== 'unresolved') mapping[key] = choice
    }
    const result = buildAudioReferenceRepairPreview(source, mapping, references.map(audio => audio.number))
    const audioError = audioMentionError(result.prompt, references.map(audio => audio.number), capacity)
    setPreview({ ...result, issues: [...new Set([
      ...result.issues,
      ...(tokens.some(token => choices[token.key] === 'unresolved') ? ['请为每处音频引用选择明确的修复方式。'] : []),
      ...(audioError ? [audioError] : []),
      ...(result.prompt.length > 4000 ? ['修复后的提示词超过4000字符，请先缩短内容。'] : []),
      ...(!canGenerateAudio ? ['当前模型不支持自动音频，请先选择支持声音生成的模型。'] : []),
    ])] })
  }
  function apply() {
    if (blocked || !preview || preview.issues.length || preview.prompt === source || !canGenerateAudio) return
    onApply(preview.prompt)
    setOpen(false)
  }

  return <div className='creation-audio-reference-recovery'>
    <p>生成对白不要求上传录音。引用过的录音需要明确重新对应；不使用录音时，可改为按角色声线生成。</p>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild><Button ref={trigger} type='button' size='sm' variant='outline' disabled={disabled}><Wrench />修复音频引用</Button></DialogTrigger>
      <DialogContent className='audio-reference-repair-dialog' onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll: true }) }}>
        <DialogHeader><DialogTitle>修复音频引用</DialogTitle><DialogDescription>选择每处引用的用途，预览后再写回草稿并开启自动生成音频。此操作不会上传文件或提交生成。</DialogDescription></DialogHeader>
        <div className='audio-reference-repair-body scroll-surface'>
          {stale && <Alert variant='destructive'><AlertTitle>当前草稿或素材已变化</AlertTitle><AlertDescription><p>请重新读取后再修复，避免覆盖新的内容。</p><Button type='button' variant='outline' disabled={disabled} onClick={loadCurrent}>重新读取当前草稿</Button></AlertDescription></Alert>}
          {!canGenerateAudio && <Alert><AlertTitle>当前模型不支持自动音频</AlertTitle><AlertDescription>请先选择支持声音生成的模型，再修复音频引用。</AlertDescription></Alert>}
          {!references.length && <p>当前没有可引用的录音。要使用固定参考音色，请先在“创作偏好”添加录音；要由模型生成声音，请选择下方对应选项。</p>}
          {!tokens.length && <p role='status'>没有识别到可对应的音频编号，请先在提示词中修正编号格式。</p>}
          {tokens.map(token => {
            const name = `${token.removed ? '已失效音频' : '音频'} ${token.number}`
            return <div className='audio-reference-repair-field' key={token.key}>
              <Label htmlFor={`repair-${token.key}`}>{name}的修复方式</Label>
              <p><code>{token.tokens.join('、')}</code> · 共{token.count}处</p>
              <Select value={String(choices[token.key] ?? 'unresolved')} disabled={blocked} onValueChange={choice => { setChoices(current => ({ ...current, [token.key]: /^\d+$/.test(choice) ? Number(choice) : choice as Choice })); setPreview(null) }}>
                <SelectTrigger id={`repair-${token.key}`} className='w-full'><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value='unresolved'>请选择修复方式</SelectItem>
                  {!token.removed && references.some(audio => audio.number === token.number) && <SelectItem value='keep'>保留当前引用</SelectItem>}
                  {canGenerateAudio && <SelectItem value='generated'>由模型生成声音</SelectItem>}
                  {references.map(audio => <SelectItem key={audio.number} value={String(audio.number)}>{`<Audio ${audio.number}> · ${audio.name}`}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          })}
          <p>改为生成声音会整理音频定义和保留要求，保留可识别的角色声线及原对白。正文含复杂音轨用途时，需要先手动整理。</p>
          {!!audios.length && <p>当前录音附件会保留。如需完全不使用录音，请在应用后移除不用的录音附件。</p>}
          {hasRoleBindings && <p>应用后需要重新确认本次角色的声音对应；人物、图片、开口顺序及项目角色资料保留。</p>}
          <Button type='button' variant='outline' disabled={blocked || !tokens.length} onClick={makePreview}>预览修复</Button>
          {preview && <>
            {!!preview.issues.length && <Alert variant='destructive'><AlertTitle>修复前需要确认</AlertTitle><AlertDescription><ul>{preview.issues.map(issue => <li key={issue}>{issue}</li>)}</ul></AlertDescription></Alert>}
            {!!preview.changes.length && <ul className='audio-reference-repair-changes'>{preview.changes.map(change => <li key={change}>{change}</li>)}</ul>}
            <div className='audio-reference-repair-field'><Label htmlFor='audio-repair-preview'>修复后的完整提示词</Label><Textarea id='audio-repair-preview' value={preview.prompt} readOnly className='scroll-surface' /></div>
          </>}
        </div>
        <DialogFooter><Button type='button' variant='outline' onClick={() => setOpen(false)}>取消</Button><Button type='button' disabled={blocked || !canGenerateAudio || !preview || !!preview.issues.length || preview.prompt === source} onClick={apply}>应用修复</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}

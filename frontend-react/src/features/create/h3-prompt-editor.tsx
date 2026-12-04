import { useRef, useState } from 'react'
import { ClipboardList } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { H3_PROMPT_FIELDS, emptyH3PromptSections, parseH3Prompt, pictureReferenceOrdinals, remapPictureReferences, serializeH3Prompt, validateH3Prompt, type H3PromptSectionKey, type H3PromptSections } from '@/lib/h3-prompt'
import { audioMentionError, pictureMentionError } from '@/lib/prompt-mentions'
import './h3-prompt-editor.css'

type Reference = { number: number; name: string }
type Props = {
  value: string
  disabled?: boolean
  images: Reference[]
  audios: Reference[]
  generateAudio: boolean
  maxReferenceAudios: number
  contextKey?: string
  onApply: (prompt: string) => void
}
type EditorTab = 'fields' | 'import' | 'preview' | 'references'
const maxLength = 4000

export function H3PromptEditor({ value, disabled = false, images, audios, generateAudio, maxReferenceAudios, contextKey = '', onApply }: Props) {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<EditorTab>('fields')
  const [sections, setSections] = useState<H3PromptSections>(emptyH3PromptSections)
  const [importText, setImportText] = useState('')
  const [importDirty, setImportDirty] = useState(false)
  const [parseIssues, setParseIssues] = useState<string[]>([])
  const [plainSource, setPlainSource] = useState(false)
  const [sourceFingerprint, setSourceFingerprint] = useState('')
  const [mapping, setMapping] = useState<Record<number, number>>({})
  const [mappingPreview, setMappingPreview] = useState<string | null>(null)
  const [mappingError, setMappingError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const fingerprint = JSON.stringify([value, contextKey, images, audios, generateAudio, maxReferenceAudios])
  const stale = open && sourceFingerprint !== fingerprint
  const preview = serializeH3Prompt(sections)
  const pendingImport = importDirty && importText !== preview
  const imageNumbers = images.map(image => image.number)
  const audioNumbers = generateAudio ? audios.map(audio => audio.number) : []
  const referenceIssues = Object.fromEntries(H3_PROMPT_FIELDS.map(field => [field.key,
    pictureMentionError(sections[field.key], imageNumbers) || audioMentionError(sections[field.key], audioNumbers, maxReferenceAudios),
  ])) as Record<H3PromptSectionKey, string>
  const completenessIssues = validateH3Prompt(sections)
  const problems = [
    ...completenessIssues,
    ...H3_PROMPT_FIELDS.flatMap(field => referenceIssues[field.key] ? [`${field.label}：${referenceIssues[field.key]}`] : []),
    ...(preview.length > maxLength ? [`合并后的完整提示词超出 ${maxLength} 字符，请缩短后再应用。`] : []),
  ]
  const ordinals = pictureReferenceOrdinals(preview)
  const mappedText = remapPictureReferences(preview, mapping)
  const mappingChangesText = mappedText !== preview
  const pendingMapping = mappingChangesText || mappingPreview !== null
  const canApply = !disabled && !stale && !parseIssues.length && !pendingImport && !pendingMapping && !problems.length

  function loadCurrent() {
    const parsed = parseH3Prompt(value)
    setSections(parsed.sections)
    setImportText(value)
    setImportDirty(false)
    setParseIssues(parsed.issues)
    setPlainSource(parsed.kind === 'plain')
    setSourceFingerprint(fingerprint)
    setMapping({})
    setMappingPreview(null)
    setMappingError('')
    setTab(parsed.issues.length ? 'import' : 'fields')
  }

  function changeOpen(next: boolean) {
    if (next) {
      if (disabled) return
      loadCurrent()
    }
    setOpen(next)
  }

  function changeSection(key: H3PromptSectionKey, text: string) {
    setSections(current => ({ ...current, [key]: text }))
    setMappingPreview(null)
    setMappingError('')
  }

  function changeTab(next: string) {
    if (next === 'import' && !importDirty && !parseIssues.length) setImportText(preview)
    setTab(next as EditorTab)
  }

  function importFullText() {
    if (disabled || stale) return
    const parsed = parseH3Prompt(importText)
    if (parsed.issues.length) {
      setParseIssues(parsed.issues)
      return
    }
    setSections(parsed.sections)
    setParseIssues([])
    setPlainSource(parsed.kind === 'plain')
    setImportDirty(false)
    setMapping({})
    setMappingPreview(null)
    setMappingError('')
    setTab('fields')
  }

  function confirmMapping() {
    if (disabled || stale || mappingPreview === null || parseIssues.length || pendingImport) return
    const parsed = parseH3Prompt(mappingPreview)
    if (parsed.issues.length) {
      setMappingError(parsed.issues.join(' '))
      return
    }
    setSections(parsed.sections)
    setImportText(mappingPreview)
    setImportDirty(false)
    setMapping({})
    setMappingPreview(null)
    setMappingError('')
  }

  function apply() {
    if (!canApply) return
    onApply(preview)
    setOpen(false)
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild><Button ref={trigger} type='button' variant='ghost' size='sm' disabled={disabled} aria-label='按 H3 规范填写'><ClipboardList />六段规范</Button></DialogTrigger>
    <DialogContent className='h3-prompt-dialog' onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll: true }) }}>
      <DialogHeader>
        <DialogTitle>H3 多图提示词规范</DialogTitle>
        <DialogDescription>按六段组织人物、镜头和声音。预览后应用，才会写回当前草稿。</DialogDescription>
      </DialogHeader>
      {stale && <Alert variant='destructive'>
        <AlertTitle>当前草稿或素材已变化</AlertTitle>
        <AlertDescription><p>为避免覆盖新的内容，请重新读取。重新读取会放弃本窗口尚未应用的修改。</p><Button type='button' variant='outline' disabled={disabled} onClick={loadCurrent}>重新读取当前草稿</Button></AlertDescription>
      </Alert>}
      <Tabs value={tab} onValueChange={changeTab} className='h3-prompt-tabs'>
        <TabsList className='h3-prompt-tab-list'>
          <TabsTrigger value='fields'>六段填写</TabsTrigger>
          <TabsTrigger value='import'>全文导入</TabsTrigger>
          <TabsTrigger value='preview'>提交预览</TabsTrigger>
          <TabsTrigger value='references'>素材对应</TabsTrigger>
        </TabsList>
        <div className='h3-prompt-body scroll-surface'>
          {parseIssues.length > 0 && <Alert variant='destructive'>
            <AlertTitle>全文需要先修正</AlertTitle>
            <AlertDescription><p>原文仍保留在“全文导入”。请修正后重新解析，避免遗漏内容。</p><ul>{parseIssues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></AlertDescription>
          </Alert>}
          {pendingImport && !parseIssues.length && <Alert>
            <AlertTitle>全文导入有未解析的修改</AlertTitle>
            <AlertDescription><p>请先解析全文，或放弃这次导入后继续编辑六段。</p><Button type='button' variant='outline' disabled={disabled || stale} onClick={() => { setImportText(preview); setImportDirty(false) }}>放弃未解析导入</Button></AlertDescription>
          </Alert>}
          {pendingMapping && <Alert>
            <AlertTitle>图片编号映射尚未确认</AlertTitle>
            <AlertDescription><p>请先在“素材对应”中预览并确认映射，或明确放弃后再应用提示词。</p><Button type='button' variant='outline' disabled={disabled || stale} onClick={() => { setMapping({}); setMappingPreview(null); setMappingError('') }}>放弃图片编号映射</Button></AlertDescription>
          </Alert>}
          {!parseIssues.length && problems.length > 0 && <Alert variant='destructive'>
            <AlertTitle>应用前需要完善</AlertTitle>
            <AlertDescription><ul>{problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul></AlertDescription>
          </Alert>}
          <TabsContent value='fields' className='h3-prompt-panel'>
            {plainSource && completenessIssues.length > 0 && <Alert role='status'><AlertDescription>原来的普通文本已保留在“分镜与对白”，请补齐其余五段。对白和剧情由你确认。</AlertDescription></Alert>}
            <div className='h3-prompt-fields'>
              {H3_PROMPT_FIELDS.map(field => <div className='h3-prompt-field' key={field.key}>
                <div className='h3-prompt-field-heading'><Label htmlFor={`h3-${field.key}`}>{field.label}</Label><code>{field.key}</code></div>
                <p id={`h3-${field.key}-hint`}>{field.hint}</p>
                <Textarea id={`h3-${field.key}`} value={sections[field.key]} rows={field.key === 'detailed_description' ? 10 : 4} placeholder={field.placeholder} disabled={disabled || stale || !!parseIssues.length} aria-invalid={!!referenceIssues[field.key] || undefined} aria-describedby={`h3-${field.key}-hint${referenceIssues[field.key] ? ` h3-${field.key}-error` : ''}`} onChange={event => changeSection(field.key, event.currentTarget.value)} />
                {referenceIssues[field.key] && <p id={`h3-${field.key}-error`}>{referenceIssues[field.key]}</p>}
              </div>)}
            </div>
          </TabsContent>
          <TabsContent value='import' className='h3-prompt-panel'>
            <Label htmlFor='h3-full-import'>完整提示词</Label>
            <p>粘贴六段全文后解析。重复标题、段落前的内容等问题会保留原文并提示处理。</p>
            <Textarea id='h3-full-import' value={importText} rows={18} disabled={disabled || stale} onChange={event => { setImportText(event.currentTarget.value); setImportDirty(true); setMappingPreview(null) }} />
            <div className='h3-prompt-actions'><Button type='button' variant='outline' disabled={disabled || stale} onClick={importFullText}>解析全文到六段</Button></div>
          </TabsContent>
          <TabsContent value='preview' className='h3-prompt-panel'>
            <Label htmlFor='h3-full-preview'>合并后的完整提示词</Label>
            <p>应用后保存这份完整文本。人物、对白和声音描述不会由此编辑器自动改写。</p>
            <Textarea id='h3-full-preview' value={preview} rows={20} readOnly />
          </TabsContent>
          <TabsContent value='references' className='h3-prompt-panel'>
            <section className='h3-prompt-reference-section' aria-labelledby='h3-picture-order'>
              <h3 id='h3-picture-order'>本次图片顺序</h3>
              <p>Picture 编号对应本次附件位置。Subject 是人物或场景身份，S 是说话人编号，三者独立。</p>
              {images.length ? <ol className='h3-prompt-reference-list'>{images.map(image => <li key={image.number}><code>{`<Picture ${image.number}>`}</code><span>{image.name}</span></li>)}</ol> : <p>当前还没有参考图。先在创作页添加图片，再按本次顺序填写。</p>}
            </section>
            <section className='h3-prompt-reference-section' aria-labelledby='h3-audio-source'>
              <h3 id='h3-audio-source'>声音与参考音频</h3>
              <p>{generateAudio ? '已开启自动生成音频。H3 可以按提示词生成对白、环境声和音效，无需上传参考音频。' : '当前未开启自动生成音频。如需模型生成声音，请在创作偏好中开启。'}</p>
              <p>不上传参考音频时，把声线写在人物定义和分镜中。只有引用真实音频文件时，才填写 Audio 标签。</p>
              {audios.length ? <ol className='h3-prompt-reference-list'>{audios.map(audio => <li key={audio.number}><code>{`<Audio ${audio.number}>`}</code><span>{audio.name}</span></li>)}</ol> : <p>当前没有参考音频文件，不需要填写任何 Audio 文件引用。</p>}
            </section>
            <section className='h3-prompt-reference-section' aria-labelledby='h3-picture-mapping'>
              <h3 id='h3-picture-mapping'>调整图片引用编号</h3>
              <p>为文稿中的图片编号指定本次附件，先预览再确认。人物编号、说话人编号、音频引用和对白保持原样。</p>
              {!ordinals.length && <p>当前正文没有 Picture 或图片引用。</p>}
              {ordinals.map(number => <div className='h3-prompt-mapping-row' key={number}>
                <Label htmlFor={`h3-map-${number}`}>{`<Picture ${number}>`}</Label>
                <Select value={mapping[number] === undefined ? 'keep' : String(mapping[number])} disabled={disabled || stale || !!parseIssues.length || pendingImport || !images.length} onValueChange={value => { setMapping(current => { const next = { ...current }; if (value === 'keep') delete next[number]; else next[number] = Number(value); return next }); setMappingPreview(null); setMappingError('') }}>
                  <SelectTrigger id={`h3-map-${number}`} aria-label={`将 Picture ${number} 对应到本次图片`} className='w-full'><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value='keep'>保留原编号</SelectItem>{images.map(image => <SelectItem key={image.number} value={String(image.number)}>{`<Picture ${image.number}> · ${image.name}`}</SelectItem>)}</SelectContent>
                </Select>
              </div>)}
              {ordinals.length > 0 && <div className='h3-prompt-actions'><Button type='button' variant='outline' disabled={disabled || stale || !!parseIssues.length || pendingImport || !mappingChangesText} onClick={() => { setMappingPreview(mappedText); setMappingError('') }}>预览图片编号映射</Button></div>}
              {mappingPreview !== null && <div className='h3-prompt-panel'>
                <Label htmlFor='h3-map-preview'>图片编号映射预览</Label>
                <Textarea id='h3-map-preview' value={mappingPreview} rows={14} readOnly />
                <div className='h3-prompt-actions'><Button type='button' variant='outline' disabled={disabled || stale} onClick={() => { setMapping({}); setMappingPreview(null); setMappingError('') }}>取消编号映射</Button><Button type='button' disabled={disabled || stale || !!parseIssues.length || pendingImport} onClick={confirmMapping}>确认图片编号映射</Button></div>
              </div>}
              {mappingError && <Alert variant='destructive'><AlertDescription>{mappingError}</AlertDescription></Alert>}
            </section>
          </TabsContent>
        </div>
      </Tabs>
      <p className='h3-prompt-count'>合并后 {preview.length} / {maxLength} 字符</p>
      <DialogFooter><Button type='button' variant='outline' onClick={() => setOpen(false)}>取消</Button><Button type='button' disabled={!canApply} onClick={apply}>应用六段提示词</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

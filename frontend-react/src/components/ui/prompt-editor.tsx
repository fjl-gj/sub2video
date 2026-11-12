import { forwardRef, useImperativeHandle, useRef, useState, type KeyboardEvent } from 'react'
import { AtSign, Maximize2 } from 'lucide-react'
import { Button } from './button'
import { Label } from './label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './dialog'
import './prompt-editor.css'

export type PromptMention = { id: string; label: string; text: string }
export type PromptEditorHandle = { open: () => void; insertMention: () => void }
type Props = {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  maxLength?: number
  placeholder?: string
  mentions?: PromptMention[]
  onDropFile?: (file: File) => void
}

export const PromptEditor = forwardRef<PromptEditorHandle, Props>(function PromptEditor({ id, label, value, onChange, disabled = false, maxLength = 4000, placeholder = '描述想生成的画面…', mentions = [], onDropFile }, ref) {
  const [open, setOpen] = useState(false)
  const [buffer, setBuffer] = useState('')
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number } | null>(null)
  const [activeMention, setActiveMention] = useState(0)
  const [error, setError] = useState('')
  const textarea = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLTextAreaElement>(null)
  const caret = useRef({ start: value.length, end: value.length })
  const focusPosition = useRef(value.length)
  const returnFocus = useRef<HTMLElement | null>(null)

  function focusEditor(position: number) {
    focusPosition.current = position
    window.requestAnimationFrame(() => {
      textarea.current?.focus({ preventScroll: true })
      textarea.current?.setSelectionRange(position, position)
    })
  }
  function show(insert = false) {
    if (disabled || insert && !mentions.length) return
    const text = open ? buffer : value
    const start = Math.min(open ? textarea.current?.selectionStart ?? caret.current.start : caret.current.start, text.length)
    const end = Math.min(open ? textarea.current?.selectionEnd ?? caret.current.end : caret.current.end, text.length)
    if (!open) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : preview.current
    setBuffer(text)
    setError('')
    setOpen(true)
    setActiveMention(0)
    setMentionRange(insert && mentions.length ? { start, end } : null)
    focusEditor(start)
  }
  useImperativeHandle(ref, () => ({ open: () => show(), insertMention: () => show(true) }))

  function choose(mention: PromptMention) {
    if (!mentionRange || disabled) return
    const next = buffer.slice(0, mentionRange.start) + mention.text + buffer.slice(mentionRange.end)
    if (next.length > maxLength) { setError(`插入后超出${maxLength}字限制，请先缩短提示词。`); return }
    setError('')
    setBuffer(next)
    setMentionRange(null)
    focusEditor(mentionRange.start + mention.text.length)
  }
  function apply() {
    if (disabled) return
    onChange(buffer)
    caret.current = { start: textarea.current?.selectionStart ?? buffer.length, end: textarea.current?.selectionEnd ?? buffer.length }
    setOpen(false)
    setMentionRange(null)
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); apply(); return }
    if (!mentionRange) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveMention(current => (current + (event.key === 'ArrowDown' ? 1 : mentions.length - 1)) % mentions.length)
    } else if (event.key === 'Enter' && mentions[activeMention]) {
      event.preventDefault(); choose(mentions[activeMention])
    } else if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); setMentionRange(null)
    }
  }
  return <div className="prompt-editor">
    <div className="prompt-editor-heading"><Label htmlFor={id}>{label}</Label><Button type="button" variant="ghost" size="icon-sm" aria-label={`展开编辑${label}`} disabled={disabled} onClick={() => show()}><Maximize2 /></Button></div>
    <textarea ref={preview} id={id} className="prompt-editor-preview" value={value} readOnly disabled={disabled} placeholder={placeholder} aria-haspopup="dialog" onClick={() => show()} onSelect={event => { caret.current = { start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd } }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); show() } }} onDragOver={event => { if (onDropFile && !disabled) event.preventDefault() }} onDrop={event => { if (!onDropFile || disabled) return; event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) onDropFile(file) }} />
    <Dialog open={open} onOpenChange={value => { setOpen(value); if (!value) setMentionRange(null) }}>
      <DialogContent className="prompt-editor-dialog" aria-describedby={undefined} onOpenAutoFocus={event => { event.preventDefault(); focusEditor(focusPosition.current) }} onCloseAutoFocus={event => { event.preventDefault(); const target = returnFocus.current; if (target?.isConnected) target.focus({ preventScroll: true }); else preview.current?.focus({ preventScroll: true }) }}>
        <DialogHeader><DialogTitle>编辑{label}</DialogTitle></DialogHeader>
        <Label className="sr-only" htmlFor={`${id}-editor`}>提示词内容</Label>
        <textarea ref={textarea} id={`${id}-editor`} className="prompt-editor-input scroll-surface" value={buffer} maxLength={maxLength} disabled={disabled} onChange={event => { const next = event.target.value; const position = event.target.selectionStart; setBuffer(next); setError(''); caret.current = { start: position, end: event.target.selectionEnd }; if (next[position - 1] === '@' && mentions.length && !(event.nativeEvent as InputEvent).isComposing) { setMentionRange({ start: position - 1, end: position }); setActiveMention(0) } else setMentionRange(null) }} onSelect={event => { caret.current = { start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd } }} onKeyDown={keyDown} aria-autocomplete="list" aria-controls={mentionRange ? `${id}-mentions` : undefined} aria-expanded={!!mentionRange} />
        {mentionRange && <div id={`${id}-mentions`} className="prompt-editor-mentions" role="listbox" aria-label="已添加图片引用">{mentions.map((mention, index) => <button type="button" key={mention.id} role="option" aria-selected={index === activeMention} aria-label={`引用${mention.text}`} onPointerDown={event => event.preventDefault()} onClick={() => choose(mention)}>{mention.text}<span>{mention.label}</span></button>)}</div>}
        {error && <p role="alert" className="prompt-editor-error">{error}</p>}
        <DialogFooter><Button type="button" variant="ghost" className="prompt-editor-mention-trigger" aria-label="插入图片引用" title={mentions.length ? '插入图片引用' : '请先添加参考图片'} disabled={disabled || !mentions.length} onClick={() => show(true)}><AtSign />引用图片</Button><Button type="button" variant="outline" onClick={() => setOpen(false)}>取消</Button><Button type="button" disabled={disabled} onClick={apply}>应用提示词</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
})

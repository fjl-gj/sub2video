import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { pictureMentionSegments } from '@/lib/prompt-mentions'

type Props = Omit<ComponentProps<'textarea'>, 'value'> & { value: string; references: readonly string[] }

// Keep native editing and selection; the noninteractive mirror supplies color only.
export const PromptTextarea = forwardRef<HTMLTextAreaElement, Props>(function PromptTextarea({ value, references, ...props }, ref) {
  const input = useRef<HTMLTextAreaElement>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [composing, setComposing] = useState(false)
  const segments = pictureMentionSegments(value, references)
  const highlighted = segments.some(segment => segment.state !== 'text')
  useImperativeHandle(ref, () => input.current!, [])

  const synchronize = useCallback(() => {
    const textarea = input.current
    const layer = mirror.current
    const text = content.current
    if (!textarea || !layer || !text) return
    const style = getComputedStyle(textarea)
    for (const property of ['font', 'font-kerning', 'font-feature-settings', 'font-variation-settings', 'font-synthesis', 'letter-spacing', 'word-spacing', 'line-height', 'text-align', 'text-indent', 'text-transform', 'tab-size', 'white-space', 'word-break', 'overflow-wrap', 'direction', 'padding']) {
      text.style.setProperty(property, style.getPropertyValue(property))
    }
    layer.style.width = `${textarea.clientWidth}px`
    layer.style.height = `${textarea.clientHeight}px`
    layer.style.left = `${textarea.offsetLeft + textarea.clientLeft}px`
    layer.style.top = `${textarea.offsetTop + textarea.clientTop}px`
    text.style.transform = `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`
  }, [])

  useLayoutEffect(synchronize, [value, highlighted, synchronize])
  useLayoutEffect(() => {
    if (!highlighted || !input.current) return
    const textarea = input.current
    const observer = new ResizeObserver(synchronize)
    observer.observe(textarea)
    textarea.addEventListener('scroll', synchronize)
    document.fonts.addEventListener('loadingdone', synchronize)
    return () => {
      observer.disconnect()
      textarea.removeEventListener('scroll', synchronize)
      document.fonts.removeEventListener('loadingdone', synchronize)
    }
  }, [highlighted, synchronize])

  return <div className="prompt-textarea" data-highlighted={highlighted} data-disabled={!!props.disabled} data-composing={composing}>
    {highlighted && <div ref={mirror} className="prompt-textarea-mirror" aria-hidden="true"><div ref={content} className="prompt-textarea-text">{segments.map(segment => segment.state === 'text' ? segment.text : <mark key={segment.start} data-reference-state={segment.state}>{segment.text}</mark>)}{'\u200b'}</div></div>}
    <textarea {...props} ref={input} value={value} onCompositionStart={event => { setComposing(true); props.onCompositionStart?.(event) }} onCompositionEnd={event => { setComposing(false); props.onCompositionEnd?.(event) }} />
  </div>
})

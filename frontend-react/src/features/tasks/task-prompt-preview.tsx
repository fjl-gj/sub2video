import { useRef } from 'react'
import { Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'

export function TaskPromptPreview({ prompt }: { prompt?: string }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLDivElement>(null)
  if (!prompt?.trim()) return null

  return <Dialog>
    <section className="task-prompt" aria-label="画面描述预览">
      <div className="task-prompt-heading">
        <h2>画面描述</h2>
        <DialogTrigger asChild><Button ref={trigger} type="button" variant="ghost" size="icon" aria-label="放大查看画面描述" title="放大查看画面描述"><Maximize2 aria-hidden="true" /></Button></DialogTrigger>
      </div>
      <p className="task-prompt-preview">{prompt}</p>
    </section>
    <DialogContent className="task-prompt-dialog" onOpenAutoFocus={event => {
      event.preventDefault()
      body.current?.focus({ preventScroll: true })
    }} onCloseAutoFocus={event => {
      event.preventDefault()
      trigger.current?.focus({ preventScroll: true })
    }}>
      <DialogHeader><DialogTitle>画面描述</DialogTitle><DialogDescription className="sr-only">完整画面描述</DialogDescription></DialogHeader>
      <div ref={body} className="task-prompt-body scroll-surface" role="region" aria-label="完整画面描述" tabIndex={0}>{prompt}</div>
    </DialogContent>
  </Dialog>
}

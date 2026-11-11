import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, FolderOpen, ImageOff, ImagePlus, Loader2, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAssetBlob } from '@/features/library/asset-media'
import type { DraftImage } from './types'
import './materials.css'

type Props = {
  inputType: 'first_last' | 'multi_image'
  images: DraftImage[]
  maxImages: number
  disabled: boolean
  onChange: (index: number, image: DraftImage) => void
  onAssetPick: (index: number) => void
}

function MaterialImage({ image, decorative = false, compact = false }: { image: DraftImage; decorative?: boolean; compact?: boolean }) {
  const local = image instanceof File ? image : null
  const remote = useAssetBlob(image && !(image instanceof File) ? image.url : undefined)
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null)
  const [failedUrl, setFailedUrl] = useState('')

  useEffect(() => {
    if (!local) return
    const url = URL.createObjectURL(local)
    setPreview({ file: local, url })
    return () => URL.revokeObjectURL(url)
  }, [local])

  const src = local ? preview?.file === local ? preview.url : '' : remote.url
  if (!image) return <ImagePlus aria-hidden="true" />
  if (remote.error || src && failedUrl === src) return <span className="creation-material-image-status" role={decorative ? undefined : 'status'}><ImageOff aria-hidden="true" />{!decorative && <span className={compact ? 'sr-only' : undefined}>图片暂不可预览</span>}</span>
  if (!src) return <span className="creation-material-image-status"><Loader2 className="animate-spin" aria-hidden="true" />{!decorative && <span className="sr-only">图片读取中</span>}</span>
  return <img src={src} alt={decorative ? '' : image.name} onError={() => setFailedUrl(src)} />
}

export function CreationMaterials({ inputType, images, maxImages, disabled, onChange, onAssetPick }: Props) {
  const firstLast = inputType === 'first_last'
  const limit = firstLast ? 2 : Math.max(1, maxImages)
  const count = (firstLast ? images.slice(0, 2) : images).filter(Boolean).length
  const vacant = images.findIndex(image => !image)
  const addIndex = vacant >= 0 ? vacant : images.length
  const canAdd = !firstLast && count < limit
  const currentIndices = firstLast ? [0, 1] : images.map((_, index) => index)
  const inputIndices = firstLast ? [0, 1] : [...new Set([...currentIndices, ...(canAdd ? [addIndex] : [])])]
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState(0)
  const [error, setError] = useState<{ index: number; image: DraftImage; message: string } | null>(null)
  const inputs = useRef(new Map<number, HTMLInputElement>())
  const trigger = useRef<HTMLButtonElement | null>(null)
  const assetAfterClose = useRef<number | null>(null)
  const previewDialog = useRef<HTMLDivElement>(null)
  const activeIndex = inputIndices.includes(selected) ? selected : inputIndices[0] ?? 0
  const activeImage = images[activeIndex] || null
  const visibleError = error && (images[error.index] || null) === error.image ? error : null
  const browsing = currentIndices.includes(activeIndex) ? currentIndices : [...currentIndices, activeIndex]
  const position = Math.max(0, browsing.indexOf(activeIndex))

  function slotLabel(index: number) {
    return firstLast ? index === 0 ? '首帧图片' : '尾帧图片' : '参考图 ' + (index + 1)
  }

  function openImage(index: number, button?: HTMLButtonElement) {
    if (button) trigger.current = button
    setSelected(index)
    setOpen(true)
  }

  function choose(index: number, file?: File) {
    if (!file || disabled) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) {
      setError({ index, image: images[index] || null, message: '请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。' })
      return
    }
    if (!images[index] && count >= limit) return
    setError(null)
    setSelected(index)
    onChange(index, file)
  }

  function remove() {
    if (disabled || !activeImage) return
    setError(null)
    if (!firstLast) setSelected(Math.max(0, Math.min(activeIndex, images.length - 2)))
    onChange(activeIndex, null)
  }

  function chooseAsset() {
    if (disabled) return
    assetAfterClose.current = activeIndex
    setOpen(false)
  }

  function navigate(direction: -1 | 1) {
    const next = browsing[position + direction]
    if (next !== undefined) {
      previewDialog.current?.focus()
      setSelected(next)
    }
  }

  function onPreviewKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      navigate(event.key === 'ArrowLeft' ? -1 : 1)
    }
  }

  const stackImages = images.map((image, index) => ({ image, index })).filter(item => item.image).slice(0, 3)

  return <>
    <div className="creation-materials" aria-label={firstLast ? '首尾帧素材' : '参考图片素材'}>
      {inputIndices.map(index => <input key={index} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-label={!firstLast && index === addIndex && !images[index] ? '添加参考图' : slotLabel(index)} disabled={disabled} ref={element => { if (element) inputs.current.set(index, element); else inputs.current.delete(index) }} onChange={event => { choose(index, event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />)}
      {firstLast ? <div className="creation-keyframe-papers">
        {[0, 1].map(index => <button key={index} type="button" className="creation-keyframe-paper" data-empty={!images[index]} disabled={disabled} aria-label={'预览' + slotLabel(index)} title={images[index]?.name || slotLabel(index)} onClick={event => openImage(index, event.currentTarget)} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); choose(index, event.dataTransfer.files[0]) }}>
          <span className="creation-paper-back" aria-hidden="true" />
          <span className="creation-paper-front"><MaterialImage image={images[index] || null} compact /><span className="creation-keyframe-label">{index === 0 ? '首帧' : '尾帧'}</span></span>
        </button>)}
      </div> : <button type="button" className="creation-reference-stack" disabled={disabled} aria-label="管理参考图片" title={count ? count + ' 张参考图片' : '添加参考图片'} onClick={event => openImage(stackImages[0]?.index ?? currentIndices[0] ?? addIndex, event.currentTarget)} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (canAdd) choose(addIndex, event.dataTransfer.files[0]) }}>
        <span className="creation-stack-papers" aria-hidden={!count}>
          {stackImages.length ? stackImages.map(({ image, index }, layer) => <span className="creation-stack-paper" data-layer={layer} key={index}><MaterialImage image={image} compact /></span>) : <><span className="creation-stack-paper" data-layer="2" /><span className="creation-stack-paper" data-layer="1" /><span className="creation-stack-paper" data-layer="0"><ImagePlus aria-hidden="true" /></span></>}
        </span>
        <span className="creation-reference-count">{count}<span aria-hidden="true"> / </span><span className="creation-reference-limit">{limit}</span></span>
      </button>}
      {!open && visibleError && <p role="alert" className="creation-material-error">{visibleError.message}</p>}
    </div>

    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent ref={previewDialog} className="creation-material-preview" onKeyDown={onPreviewKeyDown} onCloseAutoFocus={event => {
        event.preventDefault()
        const next = assetAfterClose.current
        assetAfterClose.current = null
        trigger.current?.focus()
        if (next !== null && !disabled) onAssetPick(next)
      }}>
        <DialogHeader><DialogTitle>图片预览</DialogTitle><DialogDescription className="sr-only">{slotLabel(activeIndex)}{activeImage ? '：' + activeImage.name : ''}</DialogDescription></DialogHeader>
        <div className="creation-material-preview-body scroll-surface">
          <div className="creation-material-preview-stage" role="group" aria-label="图片预览画面">
            {activeImage ? <MaterialImage image={activeImage} /> : <Button type="button" variant="secondary" disabled={disabled} onClick={() => inputs.current.get(activeIndex)?.click()}><ImagePlus aria-hidden="true" />选择图片</Button>}
            {browsing.length > 1 && <div className="creation-material-preview-navigation"><Button type="button" size="icon" variant="outline" aria-label="上一张图片" disabled={position === 0} onClick={() => navigate(-1)}><ArrowLeft aria-hidden="true" /></Button><Button type="button" size="icon" variant="outline" aria-label="下一张图片" disabled={position === browsing.length - 1} onClick={() => navigate(1)}><ArrowRight aria-hidden="true" /></Button></div>}
          </div>
          <div className="creation-material-preview-thumbs scroll-surface" aria-label="图片列表">
            {currentIndices.map(index => <button key={index} type="button" className="creation-material-thumb" aria-label={'查看' + slotLabel(index)} aria-pressed={index === activeIndex} onClick={() => setSelected(index)}><span><MaterialImage image={images[index] || null} decorative /></span><span>{firstLast ? index === 0 ? '首帧' : '尾帧' : index + 1}</span></button>)}
            {canAdd && <Button type="button" size="icon" variant="outline" disabled={disabled} aria-label="添加图片" onClick={() => { if (!disabled) { setSelected(addIndex); inputs.current.get(addIndex)?.click() } }}><Plus aria-hidden="true" /></Button>}
          </div>
        </div>
        <div className="creation-material-preview-footer">
          <span className="creation-material-preview-name" title={activeImage?.name}>{activeImage?.name || slotLabel(activeIndex)}</span>
          {visibleError?.index === activeIndex && <p role="alert" className="creation-material-error">{visibleError.message}</p>}
          <div className="creation-material-preview-actions">
            {activeImage && <Button type="button" variant="outline" disabled={disabled} onClick={() => inputs.current.get(activeIndex)?.click()}><ImagePlus className="creation-material-action-icon" aria-hidden="true" />更换图片</Button>}
            <Button type="button" variant="outline" disabled={disabled} onClick={chooseAsset}><FolderOpen className="creation-material-action-icon" aria-hidden="true" />从资产选择</Button>
            {activeImage && <Button type="button" size="icon" variant="ghost" disabled={disabled} aria-label={'移除' + slotLabel(activeIndex)} title="移除图片" onClick={remove}><Trash2 aria-hidden="true" /></Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </>
}

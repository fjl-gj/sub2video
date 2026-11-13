import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAssetBlob } from '@/features/library/asset-media'
import type { AssetSource } from './types'

export function RestoreImageReference({ assetId, blocked, onApply }: { assetId: string; blocked: boolean; onApply: (source: AssetSource) => void }) {
  const [dismissed, setDismissed] = useState('')
  const valid = /^[a-zA-Z0-9_-]{1,128}$/.test(assetId)
  const source = useAssetBlob(valid && dismissed !== assetId ? `/client/assets/${encodeURIComponent(assetId)}` : undefined)
  if (!assetId || dismissed === assetId) return null
  const close = () => {
    setDismissed(assetId)
    const url = new URL(window.location.href)
    for (const key of ['fromImage', 'project', 'canvasNode', 'sourceNode', 'group']) url.searchParams.delete(key)
    window.history.replaceState(null, '', url.pathname + url.search)
  }
  return <Dialog open onOpenChange={open => { if (!open) close() }}><DialogContent><DialogHeader><DialogTitle>使用这张图片创作视频</DialogTitle><DialogDescription>应用后会替换当前视频草稿的模式和参考图片。提示词保留，请重新预估后确认生成。</DialogDescription></DialogHeader>
    {!valid || source.error ? <p role="alert">图片无法读取，请回到资产确认。</p> : <div className="creation-image-import">{source.url ? <img src={source.url} alt="画布参考图片" /> : <p role="status">正在读取图片…</p>}</div>}
    {blocked && <p className="text-sm text-muted-foreground">请先恢复草稿或核对尚未确认的提交。</p>}
    <DialogFooter><Button variant="outline" onClick={close}>保留视频草稿</Button><Button disabled={!valid || !source.url || !!source.error || blocked} onClick={() => { onApply({ type: 'asset', id: assetId, name: '画布参考图片', url: `/client/assets/${encodeURIComponent(assetId)}` }); close() }}>应用参考图片</Button></DialogFooter>
  </DialogContent></Dialog>
}

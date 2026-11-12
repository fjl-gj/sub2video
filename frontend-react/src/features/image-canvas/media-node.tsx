import { memo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Node, NodeProps } from '@xyflow/react'
import { Download, FileImage, FolderOpen, Loader2, Save, Type } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { AssetImage } from '@/features/library/asset-media'
import { isImageTaskPending, resultPath, type CanvasItem, type ImageTask } from './types'

export type CanvasMediaNode = Node<{ item: CanvasItem; onPreview: (item: CanvasItem) => void; onDownload: (item: CanvasItem) => void; onAsset: (item: CanvasItem) => void; assetDisabled: boolean }, 'media'>

export function useImageTask(id?: string) {
  return useQuery({
    queryKey: ['image-task', id],
    queryFn: () => api.get<ImageTask>(`/client/images/tasks/${encodeURIComponent(id!)}`),
    enabled: !!id,
    refetchInterval: query => isImageTaskPending(query.state.data) ? 3000 : false,
  })
}

export const MediaNode = memo(function MediaNode({ data, selected }: NodeProps<CanvasMediaNode>) {
  const { item, onPreview, onDownload, onAsset, assetDisabled } = data
  const task = useImageTask(item.taskId)
  const path = item.assetId ? `/client/assets/${encodeURIComponent(item.assetId)}` : resultPath(task.data)
  const busy = isImageTaskPending(task.data) || !!item.clientRequestId && !item.taskId
  const name = item.text || task.data?.title || (item.type === 'text' ? '文本' : '图片')
  return <article className="image-canvas-node" data-selected={selected || undefined} data-asset-id={item.assetId} aria-label={name}>
    {item.type === 'text' ? <div className="image-canvas-text"><Type aria-hidden="true" /><p>{item.text || '文本'}</p></div> : <>
      <button type="button" className="image-canvas-node-media nodrag nopan" onClick={() => onPreview(item)} disabled={!path} aria-label={`查看 ${name}`}>
        {path ? <AssetImage path={path} name={name} /> : <div className="image-canvas-node-placeholder">{busy || task.isPending && !!item.taskId ? <Loader2 className="size-6 animate-spin" /> : <FileImage className="size-8" />}<span>{task.error ? '图片读取失败' : busy ? task.data?.status || '正在核对提交' : task.data?.status === '失败' ? '生成失败' : '图片'}</span></div>}
      </button>
      <div className="image-canvas-node-caption"><span title={name}>{name}</span>{(task.data || item.assetId) && <Badge variant={task.data?.status === '失败' ? 'destructive' : 'secondary'}>{item.assetId ? '已存资产' : task.data?.status}</Badge>}</div>
      {path && <div className="image-canvas-node-actions nodrag nopan"><Button variant="outline" size="sm" aria-label={item.assetId ? `查看此图片资产 ${name}` : `保存此图片到资产 ${name}`} disabled={assetDisabled} onClick={event => { event.stopPropagation(); onAsset(item) }}>{item.assetId ? <FolderOpen /> : <Save />}{item.assetId ? '查看资产' : '保存资产'}</Button><Button variant="ghost" size="icon-sm" aria-label={`下载此图片 ${name}`} onClick={event => { event.stopPropagation(); onDownload(item) }}><Download /></Button></div>}
      {task.data?.failureReason && <p className="image-canvas-node-error">{task.data.failureReason}</p>}
    </>}
  </article>
})

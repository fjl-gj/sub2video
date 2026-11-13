import { memo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Node, NodeProps } from '@xyflow/react'
import { Download, FileImage, FolderOpen, Info, Loader2, Save, Type, Video } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { AssetImage, useAssetBlob } from '@/features/library/asset-media'
import { isImageTaskPending, resultPath, type CanvasItem, type CanvasTask, type ImageTask } from './types'

export type CanvasMediaNode = Node<{ item: CanvasItem; onPreview: (item: CanvasItem) => void; onDownload: (item: CanvasItem) => void; onAsset: (item: CanvasItem) => void; onInspect: (item: CanvasItem) => void; assetDisabled: boolean }, 'media'>

export function useImageTask(id?: string) {
  return useQuery({
    queryKey: ['image-task', id],
    queryFn: () => api.get<ImageTask>(`/client/images/tasks/${encodeURIComponent(id!)}`),
    enabled: !!id,
    refetchInterval: query => isImageTaskPending(query.state.data) ? 3000 : false,
  })
}

export function useCanvasTask(id?: string, kind: 'image' | 'video' = 'image') {
  return useQuery({
    queryKey: kind === 'image' ? ['image-task', id] : ['task', id],
    queryFn: () => api.get<CanvasTask>(kind === 'image' ? `/client/images/tasks/${encodeURIComponent(id!)}` : `/client/tasks/${encodeURIComponent(id!)}`),
    enabled: !!id,
    refetchInterval: query => isImageTaskPending(query.state.data) ? 3000 : false,
  })
}

export function CanvasVideo({ path, name, controls = false }: { path?: string; name: string; controls?: boolean }) {
  const internal = !!path?.startsWith('/')
  const media = useAssetBlob(internal ? path : undefined)
  const source = internal ? media.url : /^https?:\/\//i.test(path || '') ? path : undefined
  if (!source) return <div className="image-canvas-node-placeholder">{path && !media.error ? <Loader2 className="size-6 animate-spin" /> : <Video className="size-8" />}<span>{media.error ? '视频读取失败' : path ? '正在读取视频' : '视频尚未就绪'}</span></div>
  return <video src={source} aria-label={name} controls={controls} muted={!controls} playsInline preload="metadata" />
}

export const MediaNode = memo(function MediaNode({ data, selected }: NodeProps<CanvasMediaNode>) {
  const { item, onPreview, onDownload, onAsset, onInspect, assetDisabled } = data
  const task = useCanvasTask(item.taskId, item.type === 'video' ? 'video' : 'image')
  const path = item.assetId ? `/client/assets/${encodeURIComponent(item.assetId)}` : resultPath(task.data)
  const busy = isImageTaskPending(task.data) || !!item.clientRequestId && !item.taskId
  const mediaLabel = item.type === 'video' ? '视频' : '图片'
  const name = item.text || task.data?.title || (item.type === 'text' ? '文本' : mediaLabel)
  return <article className="image-canvas-node" data-selected={selected || undefined} data-asset-id={item.assetId} aria-label={name}>
    {item.type === 'text' ? <div className="image-canvas-text"><Type aria-hidden="true" /><p>{item.text || '文本'}</p></div> : <>
      <button type="button" className="image-canvas-node-media nodrag nopan" onClick={() => onPreview(item)} disabled={!path} aria-label={`查看 ${name}`}>
        {path ? item.type === 'video' ? <CanvasVideo path={path} name={name} /> : <AssetImage path={path} name={name} /> : <div className="image-canvas-node-placeholder">{busy || task.isPending && !!item.taskId ? <Loader2 className="size-6 animate-spin" /> : item.type === 'video' ? <Video className="size-8" /> : <FileImage className="size-8" />}<span>{task.error ? '内容读取失败' : busy ? task.data?.status || '正在核对提交' : task.data?.status === '失败' ? '生成失败' : item.type === 'video' ? '视频' : '图片'}</span></div>}
      </button>
      <div className="image-canvas-node-caption"><span title={name}>{name}</span>{(task.data || item.assetId) && <Badge variant={task.data?.status === '失败' ? 'destructive' : 'secondary'}>{item.assetId ? '已存资产' : task.data?.status}</Badge>}</div>
      {path && <div className="image-canvas-node-actions nodrag nopan"><Button variant="outline" size="sm" aria-label={item.assetId ? `查看此${mediaLabel}资产 ${name}` : `保存此${mediaLabel}到资产 ${name}`} disabled={assetDisabled} onClick={event => { event.stopPropagation(); onAsset(item) }}>{item.assetId ? <FolderOpen /> : <Save />}{item.assetId ? '查看资产' : '保存资产'}</Button><Button variant="ghost" size="icon-sm" aria-label={`下载此${mediaLabel} ${name}`} onClick={event => { event.stopPropagation(); onDownload(item) }}><Download /></Button></div>}
      {item.taskId && <div className="image-canvas-node-origin nodrag nopan"><span>{item.groupId ? item.isGroupOutput ? '当前输出' : '候选版本' : item.type === 'video' ? 'AI-Video' : 'AI-Image'}</span><Button variant="ghost" size="sm" aria-label={`查看来源与版本 ${name}`} onClick={event => { event.stopPropagation(); onInspect(item) }}><Info />来源与版本</Button></div>}
      {task.data?.failureReason && <p className="image-canvas-node-error">{task.data.failureReason}</p>}
    </>}
  </article>
})

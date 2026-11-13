import { requestId } from './pending'
import type { TaskPayload } from './types'

export const validContextId = (value: string | null | undefined) => value && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined

export function incomingCanvasContext(search: URLSearchParams): TaskPayload['canvasContext'] {
  const projectId = validContextId(search.get('project'))
  const nodeId = validContextId(search.get('canvasNode'))
  if (!projectId || !nodeId) return undefined
  return { projectId, nodeId, sourceNodeId: validContextId(search.get('sourceNode')), groupId: validContextId(search.get('group')) }
}

export function newVideoContext(projectId: string, source?: TaskPayload['canvasContext']): NonNullable<TaskPayload['canvasContext']> {
  return { projectId, nodeId: `node_${requestId()}`, sourceNodeId: source?.nodeId, groupId: source?.groupId || source?.nodeId || `group_${requestId()}` }
}

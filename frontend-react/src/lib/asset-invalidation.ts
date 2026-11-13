import type { QueryClient } from '@tanstack/react-query'

/** One saved asset must become visible from every creator entry immediately. */
export async function refreshAssetQueries(client: QueryClient, projectId?: string, taskId?: string) {
  const projectKeys = ['project-nodes', 'project-search', 'project-tree', 'creation-asset-picker', 'canvas-project-assets', 'canvas-project-tasks', 'canvas-import-asset']
  await Promise.all([
    ...projectKeys.map(key => client.invalidateQueries({ queryKey: projectId ? [key, projectId] : [key] })),
    client.invalidateQueries({ queryKey: ['projects'] }),
    client.invalidateQueries({ queryKey: ['storage'] }),
    client.invalidateQueries({ queryKey: ['tasks'] }),
    ...(taskId ? [client.invalidateQueries({ queryKey: ['task', taskId] }), client.invalidateQueries({ queryKey: ['image-task', taskId] })] : []),
  ])
}

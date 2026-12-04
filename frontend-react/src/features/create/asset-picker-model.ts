export type PickerAsset = { id: string; name: string; type: string; url?: string; folderPath?: string[]; sourceTask?: string }
export type PickerFolder = { name: string; path: string[]; count: number }

export function imageAssets(items: PickerAsset[], allowAllImages: boolean) {
  return items.filter(item => item.type === 'image' && (allowAllImages || /\.(jpe?g|png|webp)$/i.test(item.name.trim()) || !/\.[a-z0-9]{1,8}$/i.test(item.name.trim())))
}
export function withinFolder(path: string[], parent: string[]) {
  return parent.length <= path.length && parent.every((segment, index) => path[index] === segment)
}
export function commonFolder(items: PickerAsset[]) {
  if (!items.length) return []
  const prefix = [...(items[0].folderPath || [])]
  for (const item of items) {
    const path = item.folderPath || []
    while (!withinFolder(path, prefix)) prefix.pop()
  }
  return prefix
}
export function folderContents<T extends PickerAsset>(items: T[], path: string[], search: string) {
  const scoped = items.filter(item => withinFolder(item.folderPath || [], path))
  const keyword = search.trim().toLowerCase()
  if (keyword) return { count: scoped.length, folders: [] as PickerFolder[], files: scoped.filter(item => [item.name, item.id, item.sourceTask || ''].some(value => value.toLowerCase().includes(keyword))) }
  const children = new Map<string, PickerFolder>()
  for (const item of scoped) {
    const full = item.folderPath || []
    if (full.length <= path.length) continue
    const name = full[path.length]
    const folder = children.get(name)
    if (folder) folder.count++
    else children.set(name, { name, path: [...path, name], count: 1 })
  }
  return { count: scoped.length, folders: [...children.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true })), files: scoped.filter(item => (item.folderPath || []).length === path.length) }
}

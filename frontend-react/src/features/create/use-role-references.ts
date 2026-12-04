import { useEffect, useState } from 'react'
import { attachmentKey, type RoleReference } from '@/lib/role-bindings'
import type { DraftImage } from './types'

type ResolvedReferences = {
  imageSource: DraftImage[]
  audioSource: DraftImage[]
  images: RoleReference[]
  audios: RoleReference[]
  error: string
}

// A content identity survives IndexedDB's File cloning. It never follows a
// numeric slot onto a different image or voice recording.
export function useRoleReferences(images: DraftImage[], audios: DraftImage[], enabled: boolean) {
  const [value, setValue] = useState<ResolvedReferences | null>(null)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const describe = async (files: DraftImage[]): Promise<RoleReference[]> => {
      const items = await Promise.all(files.map(async (file, index) => file
        ? { key: await attachmentKey(file), number: index + 1, name: file.name }
        : null))
      return items.filter((item): item is RoleReference => item !== null)
    }
    void Promise.all([describe(images), describe(audios)]).then(([pictureRefs, audioRefs]) => {
      if (!cancelled) setValue({ imageSource: images, audioSource: audios, images: pictureRefs, audios: audioRefs, error: '' })
    }).catch(() => {
      if (!cancelled) setValue({ imageSource: images, audioSource: audios, images: [], audios: [], error: '素材身份暂时无法读取，请重新选择后核对角色对应。' })
    })
    return () => { cancelled = true }
  }, [images, audios, enabled])
  const ready = !!value && value.imageSource === images && value.audioSource === audios
  return { images: ready ? value.images : [], audios: ready ? value.audios : [], ready, error: ready ? value.error : '' }
}

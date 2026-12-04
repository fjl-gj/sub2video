import { parseH3Prompt } from './h3-prompt'

type TaskTitleSource = {
  title?: string
  prompt?: string
  mode?: string
  duration?: string
  kind?: 'video' | 'image'
}

function neutralTaskTitle({ mode, duration, kind }: TaskTitleSource): string {
  const label = mode?.trim().replace(/^(多图参考|多图生成视频)$/, '多图视频').replace(/^(首尾帧|首尾帧生成视频)$/, '首尾帧视频').replace('生成视频', '视频') || (kind === 'image' ? '图片创作' : '视频创作')
  const detail = duration?.trim().replace(/(\d)\s+(秒|张)$/, '$1$2')
  return detail ? `${label} · ${detail}` : label
}

export function createVideoTaskTitle(prompt: string, mode: string, durationSec: number): string {
  if (parseH3Prompt(prompt).kind !== 'structured') return prompt.trim().slice(0, 36)
  return neutralTaskTitle({
    mode,
    kind: 'video',
    duration: Number.isFinite(durationSec) && durationSec > 0 ? `${durationSec}秒` : undefined,
  })
}

export function displayTaskTitle(task: TaskTitleSource): string {
  const title = task.title || ''
  const comparedTitle = title.trim()
  if (!comparedTitle) return neutralTaskTitle(task)

  const prompt = task.prompt?.trim() || ''
  if (parseH3Prompt(prompt).kind !== 'structured') return title

  // Match only the known frontend and backend defaults. An arbitrary prefix
  // or a custom name must not be treated as an automatically generated title.
  const legacyTitles = [prompt.slice(0, 36).trim(), Array.from(prompt).slice(0, 20).join('').trim()]
  return legacyTitles.includes(comparedTitle) ? neutralTaskTitle(task) : title
}

const pictures = /@图片([1-9]\d*)|<\s*Picture\s+([1-9]\d*)\s*>/gi
const audios = /@音频([1-9]\d*)|<\s*Audio\s+([1-9]\d*)\s*>/gi

export function pictureMentionSegments(prompt: string, references: readonly string[]) {
  const normalize = (token: string) => token.replace(/^<\s*Picture\s+(\d+)\s*>$/i, '@图片$1').replace(/^<\s*Audio\s+(\d+)\s*>$/i, '@音频$1')
  const available = new Set(references.map(normalize))
  const segments: { text: string; start: number; state: 'text' | 'reference' | 'invalid' }[] = []
  let cursor = 0
  for (const match of prompt.matchAll(/@(?:已移除)?(?:图片|音频)[1-9]\d*|<\s*(?:Picture|Audio)\b[^<>]*>/gi)) {
    if (match.index > cursor) segments.push({ text: prompt.slice(cursor, match.index), start: cursor, state: 'text' })
    segments.push({ text: match[0], start: match.index, state: available.has(normalize(match[0])) ? 'reference' : 'invalid' })
    cursor = match.index + match[0].length
  }
  if (cursor < prompt.length) segments.push({ text: prompt.slice(cursor), start: cursor, state: 'text' })
  return segments
}

export function removeEmptyPictureTriggers(prompt: string) {
  return prompt.split('\n').filter(line => line.trim() !== '@').join('\n')
}

export function removePictureMention(prompt: string, index: number, compact = true) {
  const removed = index + 1
  return prompt.replace(pictures, (token, localNumber: string, nativeNumber: string) => {
    const ordinal = Number(localNumber || nativeNumber)
    if (ordinal === removed) return `@已移除图片${ordinal}`
    return compact && ordinal > removed ? localNumber ? `@图片${ordinal - 1}` : `<Picture ${ordinal - 1}>` : token
  })
}

export function invalidatePictureMentions(prompt: string) {
  return prompt.replace(pictures, (_token, localNumber: string, nativeNumber: string) => `@已移除图片${localNumber || nativeNumber}`)
}

export function pictureMentionError(prompt: string, availableNumbers: number[]) {
  if (/@已移除图片[1-9]\d*/.test(prompt)) return '提示词引用的图片已移除，请重新插入引用或删除对应标记。'
  const available = new Set(availableNumbers)
  for (const match of prompt.matchAll(/@图片([+-]?\d+)|<\s*Picture\b([^<>]*)>/gi)) {
    const ordinal = (match[1] || match[2]).trim()
    if (!/^[1-9]\d*$/.test(ordinal)) return `${match[0]}的图片编号不正确，请使用已添加图片的编号。`
    if (!available.has(Number(ordinal))) return `${match[0]}没有对应图片，请重新选择引用。`
  }
  return ''
}

function outsideAudioDialogue(prompt: string, transform: (text: string) => string) {
  return prompt.split(/(<d(?:\s[^>]*)?>[\s\S]*?(?:<\/d\s*>|$))/gi)
    .map((text, index) => index % 2 ? text : transform(text)).join('')
}

export function removeAudioMention(prompt: string, index: number) {
  return outsideAudioDialogue(prompt, text => text.replace(audios, (token, localNumber: string, nativeNumber: string) => {
    const ordinal = Number(localNumber || nativeNumber)
    if (ordinal === index + 1) return `@已移除音频${ordinal}`
    return ordinal > index + 1 ? localNumber ? `@音频${ordinal - 1}` : `<Audio ${ordinal - 1}>` : token
  }))
}

export function invalidateAudioMentions(prompt: string) {
  return outsideAudioDialogue(prompt, text => text.replace(audios, (_token, localNumber: string, nativeNumber: string) => `@已移除音频${localNumber || nativeNumber}`))
}

export function audioMentionError(prompt: string, availableNumbers: number[], capacity: number) {
  if (/@已移除音频[1-9]\d*/.test(prompt)) return '提示词引用的音频已移除，请重新插入引用或删除对应标记。'
  const available = new Set(availableNumbers)
  for (const match of prompt.matchAll(/@音频([+-]?\d+)|<\s*Audio\b([^<>]*)>/gi)) {
    const ordinal = (match[1] || match[2]).trim()
    if (!/^[1-9]\d*$/.test(ordinal)) return `${match[0]}的音频编号不正确，请使用已添加音频的编号。`
    if (Number(ordinal) > capacity) return capacity ? `${match[0]}超出当前模式最多 ${capacity} 个参考音频的限制。` : '当前模式不支持参考音频，请删除提示词中的音频引用。'
    if (!available.has(Number(ordinal))) return `${match[0]}没有对应参考音频，请先添加音频或删除该引用。`
  }
  return ''
}

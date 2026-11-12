const pictures = /@图片([1-9]\d*)/g

export function pictureMentionSegments(prompt: string, references: readonly string[]) {
  const available = new Set(references)
  const segments: { text: string; start: number; state: 'text' | 'reference' | 'invalid' }[] = []
  let cursor = 0
  for (const match of prompt.matchAll(/@(?:已移除)?图片[1-9]\d*/g)) {
    if (match.index > cursor) segments.push({ text: prompt.slice(cursor, match.index), start: cursor, state: 'text' })
    segments.push({ text: match[0], start: match.index, state: match[0].startsWith('@图片') && available.has(match[0]) ? 'reference' : 'invalid' })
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
  return prompt.replace(pictures, (token, number: string) => {
    const ordinal = Number(number)
    if (ordinal === removed) return `@已移除图片${ordinal}`
    return compact && ordinal > removed ? `@图片${ordinal - 1}` : token
  })
}

export function invalidatePictureMentions(prompt: string) {
  return prompt.replace(pictures, (_token, number: string) => `@已移除图片${number}`)
}

export function pictureMentionError(prompt: string, availableNumbers: number[]) {
  if (/@已移除图片[1-9]\d*/.test(prompt)) return '提示词引用的图片已移除，请重新插入引用或删除对应标记。'
  const available = new Set(availableNumbers)
  for (const match of prompt.matchAll(pictures)) {
    if (!available.has(Number(match[1]))) return `${match[0]}没有对应图片，请重新选择引用。`
  }
  return ''
}

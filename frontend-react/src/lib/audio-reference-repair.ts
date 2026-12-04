import { parseH3Prompt, serializeH3Prompt, validateH3Prompt, type H3PromptSectionKey } from './h3-prompt'

export type AudioReferenceRepairTarget = number | 'generated'
export type AudioReferenceToken = { key: string; number: number; removed: boolean; tokens: string[]; count: number }
export type AudioReferenceRepairPreview = { prompt: string; issues: string[]; changes: string[] }

const audioPattern = /@已移除音频([1-9]\d*)|@音频([1-9]\d*)|<\s*Audio\s+([1-9]\d*)\s*>/gi
const broadAudioPattern = /@(?:已移除)?音频[+-]?\d+|<\s*Audio\b[^<>]*>/gi
const subjectPattern = /<\s*Subject\s+(\d+)\s*>/gi
const dialoguePattern = /<d(?:\s[^>]*)?>[\s\S]*?(?:<\/d\s*>|$)/gi
const otherAudioPurpose = /\b(?:BGM|soundtrack|ambience|music|full[\s_-]*track)\b|背景音乐|配乐|环境声|环境音|音效|完整音轨|整段音频|原声配音/i
const voicePurpose = /voice|timbre|音色|声线/i
const unique = <T,>(items: T[]) => [...new Set(items)]

function outsideDialogue(text: string, transform: (part: string) => string): string {
  let cursor = 0, result = ''
  for (const match of text.matchAll(dialoguePattern)) {
    result += transform(text.slice(cursor, match.index)) + match[0]
    cursor = match.index + match[0].length
  }
  return result + transform(text.slice(cursor))
}

function identity(token: string) {
  const match = /^(?:@已移除音频([1-9]\d*)|@音频([1-9]\d*)|<\s*Audio\s+([1-9]\d*)\s*>)$/i.exec(token)
  if (!match) return undefined
  const number = Number(match[1] || match[2] || match[3])
  if (!Number.isSafeInteger(number)) return undefined
  const removed = !!match[1]
  return { key: `${removed ? 'removed' : 'audio'}:${number}`, number, removed }
}

/** File slots and removed slots are distinct identities even if their numbers match. */
export function audioReferenceTokens(prompt: string): AudioReferenceToken[] {
  const sources = new Map<string, AudioReferenceToken>()
  outsideDialogue(prompt, part => {
    for (const match of part.matchAll(audioPattern)) {
      const item = identity(match[0])
      if (!item) continue
      const previous = sources.get(item.key)
      if (previous) { previous.count++; previous.tokens = unique([...previous.tokens, match[0]]) }
      else sources.set(item.key, { ...item, tokens: [match[0]], count: 1 })
    }
    return part
  })
  return [...sources.values()]
}

function generatedDescription(line: string): { subject: number; voice: string } | undefined {
  // Only an independent, explicitly assigned voice-timbre definition is safe
  // to convert automatically. Free-form directions remain for manual review.
  const token = '(?:@已移除音频[1-9]\\d*|@音频[1-9]\\d*|<\\s*Audio\\s+[1-9]\\d*\\s*>)'
  const subject = '(<\\s*Subject\\s+[1-9]\\d*\\s*>)(\\s*\\(\\s*S\\s*[1-9]\\d*\\s*\\))?'
  const english = new RegExp(`^\\s*${token}\\s+is\\s+the\\s+voice[\\s-]*timbre\\s+reference\\s+for\\s+${subject}\\s*[.。:：]\\s*(.*)$`, 'i').exec(line)
  const chinese = new RegExp(`^\\s*${token}\\s*(?:是|为)\\s*${subject}\\s*(?:的)?(?:音色|声线|声音)参考\\s*[，。:：]?\\s*(.*)$`, 'i').exec(line)
  const match = english || chinese
  if (!match) return undefined
  return { subject: Number(/\d+/.exec(match[1])![0]), voice: match[3].trim() }
}

function protectDialogue(text: string) {
  let prefix = '\uE000audio-repair-dialogue-'
  while (text.includes(prefix)) prefix += '_'
  const values: string[] = []
  const masked = text.replace(dialoguePattern, dialogue => {
    const key = `${prefix}${values.length}\uE001`
    values.push(dialogue)
    return key
  })
  return { masked, prefix, restore: (value: string) => values.reduce((result, dialogue, index) => result.replace(`${prefix}${index}\uE001`, () => dialogue), value) }
}

function removeAudioReferenceFlag(text: string) {
  return outsideDialogue(text, part => part
    .replace(/\[\s*reference\s+generation\s*\+\s*audio\s+reference\s*\]/gi, '[reference generation]')
    .replace(/(?:[\t ]*\+[\t ]*)?\[\s*audio\s+reference\s*\](?:[\t ]*\+[\t ]*)?/gi, ' ')
    .replace(/[\t ]+$/gm, '').replace(/^[\t ]+/gm, ''))
}

/** Build a preview only. A caller must obtain explicit confirmation before applying it. */
export function buildAudioReferenceRepairPreview(
  prompt: string,
  mapping: Record<string, AudioReferenceRepairTarget>,
  availableNumbers: readonly number[],
): AudioReferenceRepairPreview {
  const issues: string[] = [], changes: string[] = []
  const sources = audioReferenceTokens(prompt)
  const byKey = new Map(sources.map(source => [source.key, source]))
  const available = new Set(availableNumbers.filter(number => Number.isSafeInteger(number) && number > 0))
  for (const [key, target] of Object.entries(mapping)) {
    if (!byKey.has(key)) issues.push('音频引用已变化，请重新读取当前提示词后再修复。')
    if (target !== 'generated' && (!Number.isSafeInteger(target) || !available.has(target))) issues.push(`目标 Audio ${target} 没有对应的本次参考音频，请重新选择。`)
  }
  outsideDialogue(prompt, part => {
    for (const match of part.matchAll(broadAudioPattern)) {
      if (!identity(match[0])) issues.push(`${match[0]}的音频编号不正确，请在提示词中手动修正。`)
    }
    return part
  })
  const generatedKeys = new Set(Object.keys(mapping).filter(key => mapping[key] === 'generated'))
  let result = prompt
  const replace = (text: string) => outsideDialogue(text, part => {
    // Replace a complete Chinese voice phrase first so conversion does not
    // leave phrases such as “使用模型声音的音色”. All mappings read original tokens.
    const voicePhrase = /(?:使用|采用|参考|沿用)\s*(@已移除音频[1-9]\d*|@音频[1-9]\d*|<\s*Audio\s+[1-9]\d*\s*>)\s*的(?:音色|声线|声音)/gi
    return part.replace(voicePhrase, (whole, token: string) => {
      const key = identity(token)?.key
      if (!key || !generatedKeys.has(key)) return whole
      return '使用模型原生生成的声音'
    }).replace(audioPattern, token => {
      const key = identity(token)?.key
      if (!key || !Object.hasOwn(mapping, key)) return token
      const target = mapping[key]
      return target === 'generated' ? '模型原生生成的声音' : `<Audio ${target}>`
    })
  })

  if (generatedKeys.size) {
    const parsed = parseH3Prompt(prompt)
    if (parsed.kind !== 'structured') issues.push('改为模型生成声音需要完整六段提示词，请先在六段规范中整理；原提示词没有改变。')
    else {
      issues.push(...parsed.issues, ...validateH3Prompt(parsed.sections))
      for (const key of Object.keys(parsed.sections) as H3PromptSectionKey[]) {
        const protectedText = protectDialogue(parsed.sections[key])
        const sourceLines = protectedText.masked.split(/\r?\n/)
        const removedDefinitions = new Set<number>()
        if (key === 'subject_definitions') {
          for (const [index, line] of sourceLines.entries()) {
            const refs = audioReferenceTokens(line)
            if (!refs.some(source => generatedKeys.has(source.key))) continue
            const description = generatedDescription(line)
            const subjects = unique([...line.matchAll(subjectPattern)].map(match => Number(match[1])))
            if (refs.length !== 1 || subjects.length !== 1 || otherAudioPurpose.test(line) || !description || line.includes(protectedText.prefix)) {
              issues.push('音色定义不是独立的“音频→角色”说明，或涉及多个角色、文件或其他用途，请在六段中明确后再修复。')
              continue
            }
            const definitions = sourceLines.flatMap((candidate, position) => {
              const first = /^\s*<\s*Subject\s+([1-9]\d*)\s*>/i.exec(candidate)
              return first && Number(first[1]) === description.subject && !audioReferenceTokens(candidate).length ? [position] : []
            })
            const otherVoices = sourceLines.filter(candidate => generatedDescription(candidate)?.subject === description.subject)
            const nextLine = definitions.length === 1 ? sourceLines.slice(definitions[0] + 1).find(candidate => candidate.trim())?.trim() : undefined
            const singleSubject = definitions.length === 1 && [...sourceLines[definitions[0]].matchAll(subjectPattern)].length === 1
            if (!singleSubject || otherVoices.length !== 1 || nextLine && !/^(?:<\s*(?:Subject|Audio)\b|@(?:已移除)?音频|角色对应\s*<)/i.test(nextLine)) {
              issues.push(`Subject ${description.subject} 需要唯一单行人物定义和一份音色定义，才能保留声线并改为模型生成声音。`)
              continue
            }
            const definition = sourceLines[definitions[0]]
            sourceLines[definitions[0]] += `${/[。.!?！？；;]\s*$/.test(definition) ? '' : '；'}声音由模型原生生成${description.voice ? `：${description.voice}` : '。'}`
            removedDefinitions.add(index)
          }
        }
        const converted = sourceLines.flatMap((line, lineIndex) => {
          if (removedDefinitions.has(lineIndex)) return []
          const refs = audioReferenceTokens(line)
          const native = refs.filter(source => generatedKeys.has(source.key))
          if (!native.length) return [replace(line)]
          const plain = line.replace(dialoguePattern, '')
          const subjects = unique([...plain.matchAll(subjectPattern)].map(match => Number(match[1])))
          if (refs.length !== 1 || subjects.length > 1 || otherAudioPurpose.test(plain)) {
            issues.push('音频引用同时涉及多个角色、多个文件或配乐/环境音等用途，请在六段中拆分后再改为模型生成声音。')
            return [line]
          }
          if (key === 'subject_definitions') {
            return [line]
          }
          if (key === 'retention_analysis') {
            if (!/^\s*(?:@已移除音频[1-9]\d*|@音频[1-9]\d*|<\s*Audio\s+[1-9]\d*\s*>)/i.test(line)
              || !/\b(?:reference|fully_copy)\b/i.test(plain) || !voicePurpose.test(plain)
              || /(?:说|台词|对白)\s*[：:]|[“”"「」]/.test(plain) || line.includes(protectedText.prefix)) {
              issues.push('保留要求中的音频引用不是独立音色参考项，请手动整理后再改为模型生成声音。')
              return [line]
            }
            return []
          }
          if (key === 'non_diegetic_music') {
            issues.push('背景音乐中的音频引用需要单独处理，不能转换为角色原生声音。')
            return [line]
          }
          return [replace(line)]
        }).join('\n')
        parsed.sections[key] = protectedText.restore(converted)
      }
      const stillReferences = Object.values(parsed.sections).some(section => audioReferenceTokens(section).length > 0)
      if (!stillReferences) parsed.sections.summary = removeAudioReferenceFlag(parsed.sections.summary)
      result = serializeH3Prompt(parsed.sections)
      issues.push(...validateH3Prompt(parsed.sections))
    }
  } else result = replace(prompt)

  for (const source of audioReferenceTokens(result)) {
    if (source.removed) issues.push(`${source.tokens[0]}仍未修复，请选择当前参考音频或改为模型生成声音。`)
    else if (!available.has(source.number)) issues.push(`<Audio ${source.number}>没有对应参考音频，请明确选择修复方式。`)
  }
  for (const [key, target] of Object.entries(mapping)) {
    const source = byKey.get(key)
    if (source) changes.push(`${source.tokens.join(' / ')} → ${target === 'generated' ? '模型原生生成声音' : `<Audio ${target}>`}`)
  }
  return issues.length ? { prompt, issues: unique(issues), changes: [] } : { prompt: result, issues: [], changes }
}

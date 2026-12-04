export const H3_PROMPT_FIELDS = [
  {
    key: 'subject_definitions',
    label: '人物与素材定义',
    hint: '说明每张参考图的用途。人物、场景和说话人编号分别定义；由模型生成的声线直接写在人物描述中。',
    placeholder: '<Subject 1> 是 <Picture 1> 中的人物，保留外貌和服装。生成沉稳、吐字清晰的青年男声。',
  },
  {
    key: 'summary',
    label: '片段概要',
    hint: '说明本段时长、剧情和镜头顺序。不上传参考音频时，不声明 audio reference。',
    placeholder: '[reference generation] 一条十五秒的多图参考视频，依次描述本段的三个镜头。',
  },
  {
    key: 'retention_analysis',
    label: '保留要求',
    hint: '逐项说明必须保留的人物外貌、服装、道具、场景和空间关系。',
    placeholder: '<Subject 1> (appears in [Shot 1]): fully_preserved - 保留参考人物的外貌、发型和服装。',
  },
  {
    key: 'detailed_description',
    label: '分镜与对白',
    hint: '按播放顺序写动作、运镜和对白。说话人按本段首次发声顺序编号，原台词放在 <d> 中。',
    placeholder: '[Shot 1] 固定中景。<Subject 1> (S1) 用自然中文说：<d>[Chinese] 我回来了。</d>',
  },
  {
    key: 'overall_soundscape',
    label: '环境与动作声音',
    hint: '写环境底噪、脚步和动作音效。模型生成这些声音不要求上传参考音频。',
    placeholder: '轻微室内环境声、开门声和脚步声，环境声音不盖过对白。',
  },
  {
    key: 'non_diegetic_music',
    label: '背景音乐',
    hint: '需要音乐时说明乐器、节奏和变化；不使用背景音乐时填写 N/A。',
    placeholder: 'N/A',
  },
] as const

export type H3PromptSectionKey = typeof H3_PROMPT_FIELDS[number]['key']
export type H3PromptSections = Record<H3PromptSectionKey, string>

export function emptyH3PromptSections(): H3PromptSections {
  return {
    subject_definitions: '',
    summary: '',
    retention_analysis: '',
    detailed_description: '',
    overall_soundscape: '',
    non_diegetic_music: '',
  }
}

type DialogueRange = { start: number; end: number }

function dialogueRanges(text: string): DialogueRange[] {
  return [...text.matchAll(/<d(?:\s[^>]*)?>[\s\S]*?(?:<\/d\s*>|$)/gi)]
    .map(match => ({ start: match.index, end: match.index + match[0].length }))
}

function outsideDialogue(text: string, transform: (value: string) => string): string {
  let cursor = 0
  let result = ''
  for (const range of dialogueRanges(text)) {
    result += transform(text.slice(cursor, range.start)) + text.slice(range.start, range.end)
    cursor = range.end
  }
  return result + transform(text.slice(cursor))
}

function trimBoundaryBlankLines(value: string): string {
  return value.replace(/^(?:[\t ]*\r?\n)+/, '').replace(/(?:\r?\n[\t ]*)+$/, '')
}

function unwrapCodeFence(text: string): string {
  const match = /^\s*```(?:text|txt|plaintext)?[\t ]*\r?\n([\s\S]*?)\r?\n```[\t ]*\s*$/i.exec(text)
  return match ? match[1] : text
}

export function parseH3Prompt(text: string): {
  kind: 'empty' | 'plain' | 'structured'
  sections: H3PromptSections
  issues: string[]
} {
  const sections = emptyH3PromptSections()
  const content = unwrapCodeFence(text)
  if (!content.trim()) return { kind: 'empty', sections, issues: [] }

  const ranges = dialogueRanges(content)
  const insideDialogue = (index: number) => ranges.some(range => index >= range.start && index < range.end)
  const fieldNames = H3_PROMPT_FIELDS.map(field => field.key)
  const pattern = new RegExp(`^[\\t ]*(${fieldNames.join('|')}):[\\t ]*`, 'gmi')
  const headings = [...content.matchAll(pattern)]
    .filter(match => !insideDialogue(match.index))
    .map(match => ({
      key: match[1].toLowerCase() as H3PromptSectionKey,
      start: match.index,
      bodyStart: match.index + match[0].length,
    }))

  if (!headings.length) {
    sections.detailed_description = content
    return { kind: 'plain', sections, issues: [] }
  }

  const issues: string[] = []
  const seen = new Set<H3PromptSectionKey>()
  for (const [index, heading] of headings.entries()) {
    const end = headings[index + 1]?.start ?? content.length
    const body = trimBoundaryBlankLines(content.slice(heading.bodyStart, end))
    if (seen.has(heading.key)) {
      const label = H3_PROMPT_FIELDS.find(field => field.key === heading.key)!.label
      issues.push(`“${label}”标题重复，请在全文中合并后重新解析。`)
      // Keep the duplicate heading and body. An invalid import must never
      // quietly replace the first occurrence with the last one.
      const duplicate = trimBoundaryBlankLines(content.slice(heading.start, end))
      sections[heading.key] += `\n\n${duplicate}`
    } else {
      sections[heading.key] = body
      seen.add(heading.key)
    }
  }

  const prefix = trimBoundaryBlankLines(content.slice(0, headings[0].start))
  if (prefix.trim()) {
    issues.push('首个字段前有未归属内容，请在全文中整理后重新解析。')
    sections.detailed_description = prefix + (sections.detailed_description ? `\n\n${sections.detailed_description}` : '')
  }

  const order = [...seen].map(key => fieldNames.indexOf(key))
  if (order.some((value, index) => index > 0 && value < order[index - 1])) {
    issues.push('字段顺序与H3六段规范不一致，请在全文中调整顺序后重新解析。')
  }

  for (const match of content.matchAll(/^[\t ]*([a-z][a-z0-9]*_[a-z0-9_]+):/gmi)) {
    if (insideDialogue(match.index) || fieldNames.includes(match[1].toLowerCase() as H3PromptSectionKey)) continue
    issues.push(`检测到六段规范之外的标题“${match[1]}”，请在全文中整理后重新解析。`)
  }

  return { kind: 'structured', sections, issues: [...new Set(issues)] }
}

export function serializeH3Prompt(sections: H3PromptSections): string {
  return H3_PROMPT_FIELDS.map(field => `${field.key}:\n${trimBoundaryBlankLines(sections[field.key])}`).join('\n\n')
}

export function validateH3Prompt(sections: H3PromptSections): string[] {
  return H3_PROMPT_FIELDS.filter(field => !sections[field.key].trim()).map(field => `${field.label}不能为空。`)
}

const picturePattern = /<\s*Picture\s+(\d+)\s*>|@图片(\d+)/gi

export function pictureReferenceOrdinals(text: string): number[] {
  const values = new Set<number>()
  outsideDialogue(text, value => {
    for (const match of value.matchAll(picturePattern)) {
      const ordinal = Number(match[1] ?? match[2])
      if (Number.isSafeInteger(ordinal)) values.add(ordinal)
    }
    return value
  })
  return [...values].sort((a, b) => a - b)
}

export function remapPictureReferences(text: string, mapping: Record<number, number>): string {
  for (const [from, to] of Object.entries(mapping)) {
    if (!/^(?:0|[1-9]\d*)$/.test(from) || !Number.isSafeInteger(Number(from)) || !Number.isSafeInteger(to) || to < 1) {
      throw new Error('图片映射需要非负的原编号和从1开始的本次上传编号。')
    }
  }
  // Work from each original token once so 7→5 and 5→1 cannot become 7→1.
  // Spoken words inside <d> stay verbatim even when they contain tag-like text.
  return outsideDialogue(text, value => value.replace(picturePattern, (token, native: string | undefined, local: string | undefined) => {
    const ordinal = Number(native ?? local)
    if (!Object.hasOwn(mapping, ordinal)) return token
    return native !== undefined ? `<Picture ${mapping[ordinal]}>` : `@图片${mapping[ordinal]}`
  }))
}

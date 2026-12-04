import type { DraftImage, Source } from '../features/create/types'
import { parseH3Prompt, serializeH3Prompt, validateH3Prompt } from './h3-prompt'

export type RoleProfile = {
  id: string
  name: string
  description: string
  voiceDescription: string
  imageSources: Source[]
  audioSource?: Source
}

export type RoleAssignment = {
  roleId: string
  subjectNumber: number
  imageKeys: string[]
  audioKey?: string
  speakerOrder: number | null
}

export type RoleReference = { key: string; number: number; name: string }
export type RoleBindingDraft = {
  projectId: string
  projectRevision?: number
  roles: RoleProfile[]
  assignments: RoleAssignment[]
  appliedPrompt: string
}

export type ResolvedRoleBinding = {
  profile: RoleProfile
  subjectNumber: number
  pictureNumbers: number[]
  audioNumber?: number
  speakerNumber?: number
}

const positiveInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0
const sourceKey = (value: Source) => `${value.type}:${value.id}`
const inline = (value: string) => value.trim().replace(/\s+/g, ' ')
const unique = <T>(values: T[]) => [...new Set(values)]
const reservedLabel = /<\s*(?:Subject|Picture|Audio)\b|\(\s*S\s*\d+\s*\)|(?:^|\n)\s*[a-z]+_[a-z_]+\s*:/i

// SHA-256 (FIPS 180-4, section 6.2). HTTP intranet browsers do not expose
// SubtleCrypto, so file identity must also work without a secure context.
const sha256Round = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function sha256Fallback(bytes: Uint8Array): string {
  const rotate = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits))
  const buffer = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64)
  buffer.set(bytes)
  buffer[bytes.length] = 0x80
  const view = new DataView(buffer.buffer)
  const bitLength = bytes.length * 8
  view.setUint32(buffer.length - 8, Math.floor(bitLength / 0x100000000))
  view.setUint32(buffer.length - 4, bitLength >>> 0)
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const words = new Uint32Array(64)
  for (let offset = 0; offset < buffer.length; offset += 64) {
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4)
    for (let index = 16; index < 64; index++) {
      const left = words[index - 15], right = words[index - 2]
      const low0 = rotate(left, 7) ^ rotate(left, 18) ^ (left >>> 3)
      const low1 = rotate(right, 17) ^ rotate(right, 19) ^ (right >>> 10)
      words[index] = (words[index - 16] + low0 + words[index - 7] + low1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let index = 0; index < 64; index++) {
      const upper1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)
      const choice = (e & f) ^ (~e & g)
      const temp1 = (h + upper1 + choice + sha256Round[index] + words[index]) >>> 0
      const upper0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (upper0 + majority) >>> 0
      h = g; g = f; f = e; e = (d + temp1) >>> 0
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0
    }
    const state = [a, b, c, d, e, f, g, h]
    for (let index = 0; index < 8; index++) hash[index] = (hash[index] + state[index]) >>> 0
  }
  return Array.from(hash, value => value.toString(16).padStart(8, '0')).join('')
}

export async function attachmentKey(file: NonNullable<DraftImage>): Promise<string> {
  if (!(file instanceof File)) return sourceKey(file)
  const bytes = await file.arrayBuffer()
  const subtle = globalThis.crypto?.subtle
  const hash = subtle
    ? Array.from(new Uint8Array(await subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
    : sha256Fallback(new Uint8Array(bytes))
  return `file:${hash}:${encodeURIComponent(file.name)}:${file.size}:${file.lastModified}`
}

function referenceMap(references: RoleReference[], label: string, issues: string[]) {
  const result = new Map<string, RoleReference>()
  const numbers = new Set<number>()
  for (const reference of references) {
    if (!reference.key?.trim() || !positiveInteger(reference.number) || !reference.name?.trim()) {
      issues.push(`本次${label}的身份、编号或文件名不完整，请重新选择素材。`)
      continue
    }
    if (result.has(reference.key)) issues.push(`本次${label}存在重复素材身份，请移除重复项后重新绑定。`)
    if (numbers.has(reference.number)) issues.push(`本次${label}编号重复，请重新读取素材。`)
    result.set(reference.key, reference)
    numbers.add(reference.number)
  }
  return result
}

function validSource(value: Source) {
  return value && ['asset', 'upload'].includes(value.type) && typeof value.id === 'string' && !!value.id.trim()
}

export function resolveRoleBindings(
  roles: RoleProfile[], assignments: RoleAssignment[],
  images: RoleReference[], audios: RoleReference[],
  generateAudio: boolean, maxReferenceAudios: number,
): { bindings: ResolvedRoleBinding[]; issues: string[] } {
  const issues: string[] = []
  const profiles = new Map<string, RoleProfile>()
  for (const role of roles) {
    if (!role.id?.trim() || !role.name?.trim()) issues.push('角色身份和姓名不能为空。')
    if (profiles.has(role.id)) issues.push(`角色“${role.name}”的身份重复，请重新读取角色资料。`)
    if ([role.name, role.description, role.voiceDescription].some(value => typeof value !== 'string' || reservedLabel.test(value))) {
      issues.push(`角色“${role.name}”的资料应填写自然描述，请将编号标签留在本次对应设置中。`)
    }
    if (!Array.isArray(role.imageSources) || role.imageSources.some(source => !validSource(source)) || role.audioSource && !validSource(role.audioSource)) {
      issues.push(`角色“${role.name}”保存的素材来源格式不正确。`)
    } else if (unique(role.imageSources.map(sourceKey)).length !== role.imageSources.length) {
      issues.push(`角色“${role.name}”保存了重复图片来源。`)
    }
    profiles.set(role.id, role)
  }
  const pictures = referenceMap(images, '图片', issues)
  const sounds = referenceMap(audios, '音频', issues)
  const assignedRoles = new Set<string>()
  const subjects = new Set<number>()
  const orders: number[] = []
  const usedAudio = new Set<string>()
  const bindings: ResolvedRoleBinding[] = []
  for (const assignment of assignments) {
    const role = profiles.get(assignment.roleId)
    if (!role) { issues.push('本次对应中有已删除或不存在的角色，请重新选择。'); continue }
    const name = role.name || '未命名角色'
    if (assignedRoles.has(role.id)) issues.push(`角色“${name}”在本次对应中重复。`)
    assignedRoles.add(role.id)
    if (!positiveInteger(assignment.subjectNumber)) issues.push(`角色“${name}”的Subject编号必须是从1开始的整数。`)
    if (subjects.has(assignment.subjectNumber)) issues.push(`Subject ${assignment.subjectNumber} 同时对应多个角色，请分别指定。`)
    subjects.add(assignment.subjectNumber)
    const selectedImages = Array.isArray(assignment.imageKeys) ? assignment.imageKeys : []
    if (!selectedImages.length) issues.push(`角色“${name}”至少需要选择一张本次图片。`)
    if (unique(selectedImages).length !== selectedImages.length) issues.push(`角色“${name}”重复选择了同一图片。`)
    const pictureNumbers = selectedImages.flatMap(key => {
      const reference = pictures.get(key)
      if (!reference) { issues.push(`角色“${name}”绑定的图片已移除或替换，请重新选择。`); return [] }
      return [reference.number]
    })
    let speakerNumber: number | undefined
    if (assignment.speakerOrder !== null) {
      if (!positiveInteger(assignment.speakerOrder)) issues.push(`角色“${name}”的开口顺序必须是从1开始的整数，或选择不说话。`)
      else { speakerNumber = assignment.speakerOrder; orders.push(speakerNumber) }
      if (!generateAudio) issues.push(`角色“${name}”本次需要说话，请先在创作偏好开启自动生成音频。`)
    }
    let audioNumber: number | undefined
    if (assignment.audioKey) {
      if (!generateAudio) issues.push(`角色“${name}”绑定了参考音频，请先开启自动生成音频。`)
      if (assignment.speakerOrder === null) issues.push(`角色“${name}”绑定了参考音频，请先指定本次开口顺序。`)
      if (usedAudio.has(assignment.audioKey)) issues.push(`同一参考音频不能同时绑定多个角色，请为“${name}”分别选择。`)
      usedAudio.add(assignment.audioKey)
      const reference = sounds.get(assignment.audioKey)
      if (!reference) issues.push(`角色“${name}”绑定的音频已移除或替换，请重新选择。`)
      else {
        audioNumber = reference.number
        if (!positiveInteger(maxReferenceAudios) || audioNumber > maxReferenceAudios) issues.push(`角色“${name}”的参考音频超出当前模式支持的范围。`)
      }
    }
    bindings.push({ profile: role, subjectNumber: assignment.subjectNumber, pictureNumbers, ...(audioNumber === undefined ? {} : { audioNumber }), ...(speakerNumber === undefined ? {} : { speakerNumber }) })
  }
  const sortedOrders = [...orders].sort((a, b) => a - b)
  if (sortedOrders.some((order, index) => order !== index + 1)) issues.push('本次说话角色的开口顺序必须从1开始、连续且不重复。')
  return { bindings, issues: unique(issues) }
}

function outsideDialogue(text: string, transform: (part: string) => string): string {
  let result = '', cursor = 0
  for (const match of text.matchAll(/<d(?:\s[^>]*)?>[\s\S]*?(?:<\/d\s*>|$)/gi)) {
    result += transform(text.slice(cursor, match.index)) + match[0]
    cursor = match.index + match[0].length
  }
  return result + transform(text.slice(cursor))
}

function withoutDialogue(text: string): string {
  return text.replace(/<d(?:\s[^>]*)?>[\s\S]*?(?:<\/d\s*>|$)/gi, value => ' '.repeat(value.length))
}

const subjectLabel = /<\s*Subject\s+(\d+)\s*>/gi
const pictureLabel = /<\s*Picture\s+(\d+)\s*>/gi
const audioLabel = /<\s*Audio\s+(\d+)\s*>/gi
const pairedSpeaker = /<\s*Subject\s+(\d+)\s*>\s*\(\s*S\s*(\d+)\s*\)/gi
const speakerLabel = /\(\s*S\s*(\d+)\s*\)/gi
const bareSpeakerLabel = /\bS\s*(\d+)\b/gi
const managedRole = /^角色对应\s*<\s*Subject\s+(\d+)\s*>[：:]/i
const voiceReference = /voice[\s-]*timbre\s+reference|(?:音色|声线|声音)参考|参考(?:音色|声线|声音)/i
const otherAudioPurpose = /\b(?:BGM|music|soundtrack|ambience|rhythm|complete|copy)\b|背景音乐|环境声|音效|完整音轨|复制|节奏/i

function pictureList(numbers: number[]) { return numbers.map(number => `<Picture ${number}>`).join('、') }

function roleDescriptionLine(binding: ResolvedRoleBinding) {
  const { profile, subjectNumber, speakerNumber } = binding
  const fields = [inline(profile.name)]
  if (profile.description.trim()) fields.push(`人物补充：${inline(profile.description)}`)
  fields.push(speakerNumber === undefined ? '本次不说话' : `说话人：(S${speakerNumber})`)
  if (speakerNumber !== undefined && profile.voiceDescription.trim()) fields.push(`声线描述：${inline(profile.voiceDescription)}`)
  return `角色对应 <Subject ${subjectNumber}>：${fields.join('；')}。`
}

function updatePictures(line: string, binding: ResolvedRoleBinding, issues: string[]) {
  const matches = [...line.matchAll(pictureLabel)]
  const previous = matches.map(match => Number(match[1]))
  if (previous.length === binding.pictureNumbers.length && previous.every((number, index) => number === binding.pictureNumbers[index])) return line
  if (!matches.length) return `${line.trimEnd()}；参考图：${pictureList(binding.pictureNumbers)}。`
  const start = matches[0].index
  const end = matches.at(-1)!.index + matches.at(-1)![0].length
  const between = line.slice(start, end).replace(pictureLabel, '').replace(/[\s、,，和与及/&]+/g, '')
  if (between) {
    issues.push(`Subject ${binding.subjectNumber} 的多图定义含不同用途，无法安全改写，请先在六段中整理为连续图片列表。`)
    return line
  }
  return line.slice(0, start) + pictureList(binding.pictureNumbers) + line.slice(end)
}

export function buildRoleBindingPreview(prompt: string, bindings: ResolvedRoleBinding[]): { prompt: string; issues: string[]; changes: string[] } {
  const issues: string[] = [], changes: string[] = []
  if (/@已移除音频[1-9]\d*/.test(prompt)) return {
    prompt,
    issues: ['提示词仍有失效的参考音频引用。请先修复音频引用，重新选择对应音频并替换失效标记；不使用参考音频时，请删除这些标记，按声线描述生成对白。原提示词没有改变。'],
    changes,
  }
  const parsed = parseH3Prompt(prompt)
  if (parsed.kind !== 'structured') return { prompt, issues: ['请先在六段规范中整理完整提示词，再预览角色对应；原提示词没有改变。'], changes }
  issues.push(...parsed.issues, ...validateH3Prompt(parsed.sections))
  if (!bindings.length) issues.push('请先添加本次需要对应的角色。')
  const bySubject = new Map(bindings.map(binding => [binding.subjectNumber, binding]))
  if (bySubject.size !== bindings.length) issues.push('本次Subject编号重复，请重新指定。')
  for (const binding of bindings) {
    if (!positiveInteger(binding.subjectNumber) || !binding.pictureNumbers.length || binding.pictureNumbers.some(number => !positiveInteger(number))) issues.push(`角色“${binding.profile.name}”的Subject或图片编号不正确。`)
    if (binding.speakerNumber !== undefined && !positiveInteger(binding.speakerNumber)) issues.push(`角色“${binding.profile.name}”的说话人编号不正确。`)
    if (binding.audioNumber !== undefined && (!positiveInteger(binding.audioNumber) || binding.speakerNumber === undefined)) issues.push(`角色“${binding.profile.name}”的参考音频或开口顺序不正确。`)
  }
  const speaking = bindings.filter(binding => binding.speakerNumber !== undefined).sort((a, b) => a.speakerNumber! - b.speakerNumber!)
  if (speaking.some((binding, index) => binding.speakerNumber !== index + 1)) issues.push('本次说话人编号必须从1开始、连续且不重复。')
  const detail = withoutDialogue(parsed.sections.detailed_description)
  const pairs = [...detail.matchAll(pairedSpeaker)]
  const firstSubjects = unique(pairs.map(match => Number(match[1])))
  const expectedSubjects = speaking.map(binding => binding.subjectNumber)
  for (const binding of speaking) {
    if (!pairs.some(match => Number(match[1]) === binding.subjectNumber)) issues.push(`请在分镜与对白中为“${binding.profile.name}”标注 <Subject ${binding.subjectNumber}> (S${binding.speakerNumber})，再预览对应。`)
  }
  for (const match of pairs) {
    const binding = bySubject.get(Number(match[1]))
    if (binding?.speakerNumber === undefined) issues.push(binding ? `“${binding.profile.name}”设置为不说话，但分镜中仍有说话人标签。` : `分镜中还有未对应的说话角色 Subject ${match[1]}，请一并标定后再应用。`)
  }
  const standalone = detail.replace(pairedSpeaker, match => ' '.repeat(match.length))
  if ([...standalone.matchAll(speakerLabel)].length) issues.push('分镜中还有未对应到Subject的旁白或说话人，请先明确其角色归属。')
  const currentSubjects = firstSubjects.filter(number => bySubject.get(number)?.speakerNumber !== undefined)
  if (currentSubjects.length === expectedSubjects.length && currentSubjects.some((number, index) => number !== expectedSubjects[index])) {
    issues.push('填写的开口顺序与分镜中首次出现的说话角色顺序不一致，请调整顺序或分镜。')
  }
  const sections = { ...parsed.sections }
  const lines = sections.subject_definitions.split(/\r?\n/)
  const removed = new Set<number>()
  const definitionLines = new Map<number, number[]>()
  const managedLines = new Map<number, number[]>()
  const audioRows: Array<{ index: number; audio: number; subject: number; line: string }> = []
  for (const [index, line] of lines.entries()) {
    const managed = managedRole.exec(line.trim())
    if (managed) {
      const number = Number(managed[1])
      if (bySubject.has(number)) managedLines.set(number, [...managedLines.get(number) || [], index])
      continue
    }
    const subjects = [...line.matchAll(subjectLabel)].map(match => Number(match[1]))
    const audios = [...line.matchAll(audioLabel)].map(match => Number(match[1]))
    if (audios.length) {
      const boundSubjects = subjects.filter(number => bySubject.has(number))
      const audioCollision = bindings.some(binding => binding.audioNumber !== undefined && audios.includes(binding.audioNumber))
      if (!boundSubjects.length && !audioCollision) continue
      const simple = audios.length === 1 && subjects.length === 1 && voiceReference.test(line) && !otherAudioPurpose.test(line)
      if (!simple) { issues.push(`参考音频定义包含多个角色或其他用途，请先在六段中拆分：${audios.map(number => `Audio ${number}`).join('、')}。`); continue }
      if (!bySubject.has(subjects[0])) { issues.push(`Audio ${audios[0]} 已用于未对应的角色，请重新选择音频。`); continue }
      audioRows.push({ index, audio: audios[0], subject: subjects[0], line })
      continue
    }
    const first = /^\s*<\s*Subject\s+(\d+)\s*>/.exec(line)
    if (first && bySubject.has(Number(first[1]))) {
      const number = Number(first[1])
      if (subjects.length !== 1) issues.push(`Subject ${number} 的定义同时包含其他Subject，请先拆分为独立定义。`)
      definitionLines.set(number, [...definitionLines.get(number) || [], index])
      const next = lines[index + 1]?.trim()
      if (next && !/^(?:<\s*(?:Subject|Audio)\b|角色对应\s*<)/i.test(next)) issues.push(`Subject ${number} 的定义跨多行，请先合并为单行后再对应。`)
    } else if (subjects.some(number => bySubject.has(number))) {
      issues.push('人物定义中有无法独立识别的角色说明，请先整理为以Subject标签开头的单行。')
    }
  }
  // Speaker identities are global to the target video. A label in the summary
  // must not retain the old number after the detailed shots have been updated.
  // Managed role notes and simple voice-reference lines are rebuilt below.
  const speakerSections = { ...sections, subject_definitions: lines.filter((line, index) => {
    const managed = managedRole.exec(line.trim())
    return !(managed && bySubject.has(Number(managed[1]))) && !audioRows.some(row => row.index === index)
  }).join('\n') }
  const renumbering = Object.values(speakerSections).some(text => [...withoutDialogue(text).matchAll(pairedSpeaker)]
    .some(match => {
      const target = bySubject.get(Number(match[1]))?.speakerNumber
      return target !== undefined && target !== Number(match[2])
    })) || audioRows.some(row => [...row.line.matchAll(pairedSpeaker)].some(match => bySubject.get(Number(match[1]))?.speakerNumber !== Number(match[2])))
  const sectionNames: Record<keyof typeof speakerSections, string> = {
    subject_definitions: '人物与素材定义', summary: '片段概要', retention_analysis: '保留要求',
    detailed_description: '分镜与对白', overall_soundscape: '环境与动作声音', non_diegetic_music: '背景音乐',
  }
  for (const key of Object.keys(speakerSections) as Array<keyof typeof speakerSections>) {
    const text = withoutDialogue(speakerSections[key])
    if (key === 'retention_analysis' && [...text.matchAll(bareSpeakerLabel)].length) {
      issues.push('保留要求中不应包含说话人S编号，请保留Subject身份及画面保留要求，并在分镜与对白中标注发声。')
      continue
    }
    for (const match of text.matchAll(pairedSpeaker)) {
      if (!bySubject.get(Number(match[1]))?.speakerNumber) issues.push(`“${sectionNames[key]}”中还有未对应的说话角色 Subject ${match[1]}，请一并标定后再应用。`)
    }
    if (renumbering) {
      const unpaired = text.replace(pairedSpeaker, match => ' '.repeat(match.length))
      const numbers = unique([...unpaired.matchAll(bareSpeakerLabel)].map(match => Number(match[1])))
      if (numbers.length) issues.push(`“${sectionNames[key]}”中的 ${numbers.map(number => `S${number}`).join('、')} 没有明确Subject对应，无法安全重编号，请先核对全文。`)
    }
  }
  const additions: string[] = []
  for (const binding of bindings) {
    const { subjectNumber, profile, speakerNumber, audioNumber } = binding
    const previous = definitionLines.get(subjectNumber) || []
    if (previous.length > 1) issues.push(`Subject ${subjectNumber} 有多条定义，请先合并后再对应。`)
    if (previous.length === 1) {
      const index = previous[0]
      lines[index] = updatePictures(lines[index], binding, issues)
    } else additions.push(`<Subject ${subjectNumber}> 是 ${pictureList(binding.pictureNumbers)} 中的${inline(profile.name)}。`)
    for (const index of managedLines.get(subjectNumber) || []) removed.add(index)
    additions.push(roleDescriptionLine(binding))
    const oldAudio = audioRows.filter(row => row.subject === subjectNumber)
    if (oldAudio.length > 1) issues.push(`Subject ${subjectNumber} 有多条参考音频定义，请先明确保留哪一条。`)
    for (const row of oldAudio) {
      const otherText = Object.entries(sections).filter(([key]) => key !== 'subject_definitions').map(([, text]) => withoutDialogue(text)).join('\n')
        + '\n' + lines.filter((_line, index) => index !== row.index && !removed.has(index) && !managedRole.test(_line)).join('\n')
      if (row.audio !== audioNumber && [...otherText.matchAll(audioLabel)].some(match => Number(match[1]) === row.audio)) {
        issues.push(`Audio ${row.audio} 在其他段落仍有引用，不能自动移除或改绑，请先核对全文。`)
      }
      removed.add(row.index)
    }
    if (audioNumber !== undefined && speakerNumber !== undefined) {
      const voice = inline(profile.voiceDescription)
      additions.push(`<Audio ${audioNumber}> is the voice-timbre reference for <Subject ${subjectNumber}> (S${speakerNumber}).${voice ? ` ${voice}` : ''}`)
    }
    changes.push(`${profile.name} → Subject ${subjectNumber} → ${binding.pictureNumbers.map(number => `Picture ${number}`).join('、')} → ${speakerNumber === undefined ? '不说话' : `S${speakerNumber}`} → ${audioNumber === undefined ? '不使用参考音频' : `Audio ${audioNumber}`}`)
  }
  if (unique(bindings.flatMap(binding => binding.audioNumber === undefined ? [] : [binding.audioNumber])).length !== bindings.filter(binding => binding.audioNumber !== undefined).length) issues.push('同一参考音频对应多个角色，请分别选择。')
  if (issues.length) return { prompt, issues: unique(issues), changes: [] }
  sections.subject_definitions = [...lines.filter((_line, index) => !removed.has(index)), ...additions].join('\n').trim()
  for (const key of Object.keys(sections) as Array<keyof typeof sections>) {
    sections[key] = outsideDialogue(sections[key], text => text.replace(pairedSpeaker, (token, subject: string) => {
      const number = bySubject.get(Number(subject))?.speakerNumber
      return number === undefined ? token : `<Subject ${Number(subject)}> (S${number})`
    }))
  }
  return { prompt: serializeH3Prompt(sections), issues: [], changes }
}

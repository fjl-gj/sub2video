import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { serializeH3Prompt, parseH3Prompt } from '../src/lib/h3-prompt'
import {
  attachmentKey, resolveRoleBindings, buildRoleBindingPreview,
  type RoleProfile, type RoleAssignment, type RoleReference,
} from '../src/lib/role-bindings'

const roles: RoleProfile[] = [
  { id: 'lin', name: '林峰', description: '24岁，黄黑骑手服。', voiceDescription: '沉稳清晰的青年男声。', imageSources: [{ type: 'asset', id: 'lin-picture' }] },
  { id: 'liu', name: '刘猛', description: '寸头金链，敞怀骑手背心。', voiceDescription: '低沉、慢速、带调笑语气。', imageSources: [{ type: 'asset', id: 'liu-picture' }] },
  { id: 'ru', name: '柳如烟', description: '低盘发，米白针织衫。', voiceDescription: '温柔而坚定的女声。', imageSources: [{ type: 'asset', id: 'ru-picture' }] },
]
const pictures: RoleReference[] = [
  { key: 'asset:lin-picture', number: 1, name: '林峰.png' },
  { key: 'asset:ru-picture', number: 2, name: '柳如烟.png' },
  { key: 'asset:liu-picture', number: 4, name: '刘猛.png' },
  { key: 'asset:scene', number: 5, name: '外卖站.png' },
]
const audios: RoleReference[] = [
  { key: 'asset:lin-audio', number: 1, name: '林峰.mp3' },
  { key: 'asset:ru-audio', number: 2, name: '柳如烟.mp3' },
  { key: 'asset:liu-audio', number: 3, name: '刘猛.mp3' },
]
function assignments(withAudio = true): RoleAssignment[] {
  return [
    { roleId: 'lin', subjectNumber: 1, imageKeys: ['asset:lin-picture'], speakerOrder: 1, ...(withAudio ? { audioKey: 'asset:lin-audio' } : {}) },
    { roleId: 'liu', subjectNumber: 4, imageKeys: ['asset:liu-picture'], speakerOrder: 2, ...(withAudio ? { audioKey: 'asset:liu-audio' } : {}) },
    { roleId: 'ru', subjectNumber: 2, imageKeys: ['asset:ru-picture'], speakerOrder: 3, ...(withAudio ? { audioKey: 'asset:ru-audio' } : {}) },
  ]
}
function prompt(withAudio = true) {
  return serializeH3Prompt({
    subject_definitions: [
      '<Subject 1> 是 <Picture 7> 中的青年男性（林峰），额头微汗，攥着红色医院催缴单。',
      '<Subject 2> 是 <Picture 2> 中的成年女性（柳如烟），低盘发，手提保温汤桶。',
      '<Subject 4> 是 <Picture 4> 左半部分的青年壮汉（刘猛），寸头金链。',
      '<Subject 7> 是 <Picture 5> 中的星火外卖站大院环境。',
      ...(withAudio ? [
        '<Audio 1> is the voice-timbre reference for <Subject 1> (S1). Worried, steady male voice.',
        '<Audio 2> is the voice-timbre reference for <Subject 2> (S2). Gentle female voice.',
        '<Audio 3> is the voice-timbre reference for <Subject 4> (S4). Slow, teasing voice.',
      ] : []),
    ].join('\n'),
    summary: '十五秒、三镜硬切，人物身份与场景保持一致。',
    retention_analysis: '<Subject 1> (appears in [Shot 1]): fully_preserved - 保持骑手服。\n<Subject 7>: fully_preserved - 保持大院环境。',
    detailed_description: '[Shot 1] <Subject 1> (S1) 低语：<d>[Chinese] 六点前凑不够三万块，妈的药就要停了。\n台词中的 <Subject 4> (S4) 和 <Audio 9> 必须原样！</d>\n[Shot 2] At 00:05.000, <Subject 4> (S4) 说：<d>[Chinese] 柳嫂子来送汤啊？</d>\n[Shot 3] At 00:10.500, <Subject 2> (S2) 呵斥：<d>[Chinese] 刘猛你放尊重点！</d>',
    overall_soundscape: '盛夏蝉鸣、纸张轻响，唯一一声拍击。',
    non_diegetic_music: 'N/A',
  })
}
const resolved = (withAudio = true) => resolveRoleBindings(roles, assignments(withAudio), pictures, audios, true, 3)

test('attachment identities follow persisted source ids and local file contents rather than array position', async () => {
  expect(await attachmentKey({ type: 'asset', id: 'picture', name: 'same.png', url: '/private/one' })).toBe('asset:picture')
  expect(await attachmentKey({ type: 'upload', id: 'picture', name: 'same.png', url: '/private/two' })).toBe('upload:picture')
  const options = { type: 'image/png', lastModified: 123 }
  const first = new File(['original'], 'same.png', options)
  const restored = new File(['original'], 'same.png', options)
  const replaced = new File(['replaced'], 'same.png', options)
  expect(await attachmentKey(first)).toBe(await attachmentKey(restored))
  expect(await attachmentKey(first)).not.toBe(await attachmentKey(replaced))
  expect(await attachmentKey(first)).not.toContain('original')
})

test('HTTP fallback matches SHA256 known vectors and handles padding boundaries without SubtleCrypto', async () => {
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined })
  try {
    // NIST SHA256 examples: https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Standards-and-Guidelines/documents/examples/SHA256.pdf
    const vectors = [
      ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
      ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
      ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ]
    for (const [value, expected] of vectors) {
      const key = await attachmentKey(new File([value], '向量.png', { lastModified: 7 }))
      expect(key.split(':')[1]).toBe(expected)
    }
    for (const length of [55, 56, 63, 64, 65, 127, 1024, 65_537]) {
      const bytes = Uint8Array.from({ length }, (_value, index) => (index * 113 + 19) % 256)
      expect((await attachmentKey(new File([bytes], 'boundary.wav', { lastModified: 7 }))).split(':')[1]).toBe(createHash('sha256').update(bytes).digest('hex'))
    }
    const options = { type: 'image/png', lastModified: 123 }
    const first = new File(['original'], 'same.png', options)
    const replaced = new File(['replaced'], 'same.png', options)
    expect(first.size).toBe(replaced.size)
    expect(await attachmentKey(first)).not.toBe(await attachmentKey(replaced))
  } finally {
    if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto)
    else Reflect.deleteProperty(globalThis, 'crypto')
  }
})

test('roles resolve independently numbered pictures, subjects, speakers and audio by real identities', () => {
  const result = resolved()
  expect(result.issues).toEqual([])
  expect(result.bindings.map(({ profile, ...binding }) => ({ name: profile.name, ...binding }))).toEqual([
    { name: '林峰', subjectNumber: 1, pictureNumbers: [1], audioNumber: 1, speakerNumber: 1 },
    { name: '刘猛', subjectNumber: 4, pictureNumbers: [4], audioNumber: 3, speakerNumber: 2 },
    { name: '柳如烟', subjectNumber: 2, pictureNumbers: [2], audioNumber: 2, speakerNumber: 3 },
  ])
  const reordered = pictures.map(reference => ({ ...reference, number: 10 - reference.number }))
  expect(resolveRoleBindings(roles, assignments(), reordered, audios, true, 3).bindings[0].pictureNumbers).toEqual([9])
})

test('multiple roles can share an image and one role can use more than one image', () => {
  const selections = assignments(false)
  selections[1].imageKeys = ['asset:lin-picture']
  selections[0].imageKeys.push('asset:ru-picture')
  const result = resolveRoleBindings(roles, selections, pictures, [], true, 0)
  expect(result.issues).toEqual([])
  expect(result.bindings[0].pictureNumbers).toEqual([1, 2])
  expect(result.bindings[1].pictureNumbers).toEqual([1])
})

test('removed or replaced attachment identities cannot rebind to the remaining file at the same ordinal', () => {
  const nextPictures = [{ key: 'asset:replacement', number: 1, name: '替换图.png' }, ...pictures.slice(1)]
  const result = resolveRoleBindings(roles, assignments(), nextPictures, audios.slice(1), true, 3)
  expect(result.issues.join(' ')).toContain('图片已移除或替换')
  expect(result.issues.join(' ')).toContain('音频已移除或替换')
  expect(result.bindings[0].pictureNumbers).toEqual([])
  expect(result.bindings[0].audioNumber).toBeUndefined()
})

test('duplicate profile, assignment, subject, reference identities and reference ordinals are rejected', () => {
  const selections = assignments()
  selections[1].subjectNumber = 1
  selections.push({ ...selections[0] })
  const result = resolveRoleBindings([...roles, { ...roles[0] }], selections, [...pictures, { ...pictures[0] }], audios, true, 3)
  const text = result.issues.join(' ')
  expect(text).toContain('身份重复')
  expect(text).toContain('本次对应中重复')
  expect(text).toContain('同时对应多个角色')
  expect(text).toContain('重复素材身份')
  expect(text).toContain('编号重复')
})

test('missing roles, malformed source data and manually embedded numbering labels are rejected', () => {
  const invalid = structuredClone(roles)
  invalid[0].imageSources = [{ type: 'asset', id: '' }]
  invalid[1].description = '请使用 <Subject 8>。'
  const selections = assignments()
  selections.push({ roleId: 'deleted', subjectNumber: 8, imageKeys: [], speakerOrder: null })
  const result = resolveRoleBindings(invalid, selections, pictures, audios, true, 3)
  expect(result.issues.join(' ')).toContain('素材来源格式不正确')
  expect(result.issues.join(' ')).toContain('自然描述')
  expect(result.issues.join(' ')).toContain('已删除或不存在')
})

test('speaker order is explicit, continuous, unique and separate from subject order', () => {
  for (const order of [0, 2, 4]) {
    const selections = assignments(false)
    selections[0].speakerOrder = order
    expect(resolveRoleBindings(roles, selections, pictures, [], true, 0).issues.join(' ')).toMatch(/开口顺序/)
  }
  const selections = assignments(false)
  selections[0].speakerOrder = null
  selections[1].speakerOrder = 1
  selections[2].speakerOrder = 2
  const result = resolveRoleBindings(roles, selections, pictures, [], true, 0)
  expect(result.issues).toEqual([])
  expect(result.bindings[0].speakerNumber).toBeUndefined()
  expect(result.bindings[1].speakerNumber).toBe(1)
})

test('audio binding requires generated audio, a speaking role and the current supported capacity', () => {
  const selections = assignments()
  selections[0].speakerOrder = null
  selections[1].speakerOrder = 1
  selections[2].speakerOrder = 2
  selections[2].audioKey = 'asset:liu-audio'
  const text = resolveRoleBindings(roles, selections, pictures, audios, false, 2).issues.join(' ')
  expect(text).toContain('开启自动生成音频')
  expect(text).toContain('先指定本次开口顺序')
  expect(text).toContain('超出当前模式')
  expect(text).toContain('同时绑定多个角色')
})

test('native generated voices require no audio attachment and no fictional Audio token is added', () => {
  const result = resolved(false)
  expect(result.issues).toEqual([])
  const input = prompt(false).replace(' 和 <Audio 9>', '')
  const preview = buildRoleBindingPreview(input, result.bindings)
  expect(preview.issues).toEqual([])
  expect(preview.prompt).not.toContain('<Audio')
  expect(preview.prompt).toContain('声线描述：沉稳清晰的青年男声。')
})

test('a removed voice reference in the detailed shots cannot pass role preview after selecting audio again', () => {
  const input = prompt(false).replace('低语：', '使用 @已移除音频1 的音色低语：')
  const preview = buildRoleBindingPreview(input, resolved().bindings)
  expect(preview.issues).toHaveLength(1)
  expect(preview.issues[0]).toContain('修复音频引用')
  expect(preview.issues[0]).toContain('按声线描述生成对白')
  expect(preview.prompt).toBe(input)
  expect(preview.changes).toEqual([])
})

test('a removed top-level voice definition reports its lost audio rather than malformed Subject definitions', () => {
  const input = prompt().replace('<Audio 1>', '@已移除音频1')
  const preview = buildRoleBindingPreview(input, resolved().bindings)
  expect(preview.issues).toHaveLength(1)
  expect(preview.issues[0]).toContain('失效的参考音频引用')
  expect(preview.issues[0]).not.toMatch(/跨多行|无法独立识别/)
  expect(preview.prompt).toBe(input)
  expect(preview.changes).toEqual([])
})

test('explicitly removing a lost audio instruction permits native voices without adding file references or changing dialogue', () => {
  const input = prompt(false).replace(' 和 <Audio 9>', '')
  const invalid = input.replace('低语：', '使用 @已移除音频1 的音色低语：')
  expect(buildRoleBindingPreview(invalid, resolved(false).bindings).issues.length).toBeGreaterThan(0)
  const repaired = invalid.replace('使用 @已移除音频1 的音色', '')
  const preview = buildRoleBindingPreview(repaired, resolved(false).bindings)
  expect(preview.issues).toEqual([])
  expect(preview.prompt).not.toMatch(/<\s*Audio\b|@已移除音频/)
  expect(preview.prompt).toContain('声线描述：沉稳清晰的青年男声。')
  expect([...preview.prompt.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0]))
    .toEqual([...input.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0]))
})

test('preview preserves scene Subject7, original character descriptions, dialogue and unrelated sections', () => {
  const input = prompt()
  const before = parseH3Prompt(input).sections
  const preview = buildRoleBindingPreview(input, resolved().bindings)
  expect(preview.issues).toEqual([])
  const after = parseH3Prompt(preview.prompt).sections
  expect(after.subject_definitions).toContain('<Subject 7> 是 <Picture 5> 中的星火外卖站大院环境。')
  expect(after.subject_definitions).toContain('额头微汗，攥着红色医院催缴单。')
  expect(after.subject_definitions).toContain('<Subject 1> 是 <Picture 1>')
  for (const key of ['summary', 'retention_analysis', 'overall_soundscape', 'non_diegetic_music'] as const) expect(after[key]).toBe(before[key])
  expect([...after.detailed_description.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0])).toEqual([...before.detailed_description.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0]))
  expect(after.detailed_description).toContain('<Subject 4> (S2) 说')
  expect(after.detailed_description).toContain('<Subject 2> (S3) 呵斥')
  expect(after.detailed_description).toContain('台词中的 <Subject 4> (S4) 和 <Audio 9> 必须原样！')
  expect(preview.changes).toHaveLength(3)
})

test('reserved removed-audio labels remain blocked even when placed in dialogue', () => {
  const source = prompt(false).replace('台词中的', '台词中的@已移除音频1与')
  const preview = buildRoleBindingPreview(source, resolved(false).bindings)
  expect(preview.issues.join(' ')).toContain('失效的参考音频引用')
  expect(preview.prompt).toBe(source)
  expect(preview.prompt.match(/<d>[\s\S]*?<\/d>/g)).toEqual(source.match(/<d>[\s\S]*?<\/d>/g))
})

test('speaker swaps operate once by original subject and audio definitions follow the same chosen identity', () => {
  const preview = buildRoleBindingPreview(prompt(), resolved().bindings)
  expect(preview.issues).toEqual([])
  const definitions = parseH3Prompt(preview.prompt).sections.subject_definitions
  expect(definitions).toContain('<Audio 3> is the voice-timbre reference for <Subject 4> (S2).')
  expect(definitions).toContain('<Audio 2> is the voice-timbre reference for <Subject 2> (S3).')
  expect(definitions).not.toContain('<Subject 4> (S3)')
})

test('explicit subject and speaker pairs stay consistent in every section while dialogue literals stay exact', () => {
  const sections = parseH3Prompt(prompt()).sections
  sections.summary = '<Subject 1> (S1) 发愁；<Subject 4> (S4) 调笑；<Subject 2> (S2) 呵斥。'
  sections.overall_soundscape = '<Subject 4> (S4) 的男声与 <Subject 2> (S2) 的呵斥，不盖过对白。'
  sections.non_diegetic_music = 'N/A。<d>[Chinese] 台词里的 S4、(S2)、<Subject 4> (S4) 不要改。</d>'
  const originalDialogue = sections.non_diegetic_music
  const first = buildRoleBindingPreview(serializeH3Prompt(sections), resolved().bindings)
  expect(first.issues).toEqual([])
  const after = parseH3Prompt(first.prompt).sections
  expect(after.summary).toBe('<Subject 1> (S1) 发愁；<Subject 4> (S2) 调笑；<Subject 2> (S3) 呵斥。')
  expect(after.overall_soundscape).toBe('<Subject 4> (S2) 的男声与 <Subject 2> (S3) 的呵斥，不盖过对白。')
  expect(after.non_diegetic_music).toBe(originalDialogue)
  const second = buildRoleBindingPreview(first.prompt, resolved().bindings)
  expect(second.issues).toEqual([])
  expect(second.prompt).toBe(first.prompt)
})

test('renumbering rejects unpaired speaker references outside the detailed shots instead of leaving a stale voice', () => {
  for (const key of ['subject_definitions', 'summary', 'overall_soundscape', 'non_diegetic_music'] as const) {
    const sections = parseH3Prompt(prompt()).sections
    sections[key] += '\n沿用 S4 的声音与节奏。'
    const input = serializeH3Prompt(sections)
    const preview = buildRoleBindingPreview(input, resolved().bindings)
    expect(preview.issues.join(' ')).toContain('没有明确Subject对应')
    expect(preview.prompt).toBe(input)
    expect(preview.changes).toEqual([])
  }
})

test('retention analysis rejects speaker numbers even when paired to a known subject or unchanged', () => {
  for (const reference of ['<Subject 1> (S1)', 'S4']) {
    const sections = parseH3Prompt(prompt()).sections
    sections.retention_analysis += `\n${reference}：保持原样。`
    const input = serializeH3Prompt(sections)
    const preview = buildRoleBindingPreview(input, resolved().bindings)
    expect(preview.issues.join(' ')).toContain('保留要求中不应包含说话人S编号')
    expect(preview.prompt).toBe(input)
  }
})

test('unmapped speaker pairs in the summary cannot claim the number assigned to another role', () => {
  const sections = parseH3Prompt(prompt()).sections
  sections.summary += '\n<Subject 9> (S1) 负责旁白。'
  const input = serializeH3Prompt(sections)
  const preview = buildRoleBindingPreview(input, resolved().bindings)
  expect(preview.issues.join(' ')).toContain('“片段概要”中还有未对应的说话角色 Subject 9')
  expect(preview.prompt).toBe(input)
})

test('applying the same preview again is idempotent and never duplicates supplemental role or audio lines', () => {
  const first = buildRoleBindingPreview(prompt(), resolved().bindings)
  const second = buildRoleBindingPreview(first.prompt, resolved().bindings)
  expect(first.issues).toEqual([])
  expect(second.issues).toEqual([])
  expect(second.prompt).toBe(first.prompt)
  expect(second.prompt.match(/角色对应 <Subject 1>/g)).toHaveLength(1)
  expect(second.prompt.match(/<Audio 1> is/g)).toHaveLength(1)
})

test('a new subject can be defined without dropping existing scene definitions', () => {
  const input = prompt(false).replace(/^<Subject 1> 是 .*\n/m, '')
  const preview = buildRoleBindingPreview(input, resolved(false).bindings)
  expect(preview.issues).toEqual([])
  expect(preview.prompt).toContain('<Subject 1> 是 <Picture 1> 中的林峰。')
  expect(preview.prompt).toContain('<Subject 7> 是 <Picture 5> 中的星火外卖站大院环境。')
})

test('plain, incomplete and malformed structured prompts are retained unchanged on rejection', () => {
  for (const input of ['林峰走进房间，说我回来了。', 'subject_definitions:\n<Subject 1> 是人物。', `${prompt()}\n\nsummary:\n重复概要`]) {
    const preview = buildRoleBindingPreview(input, resolved().bindings)
    expect(preview.issues.length).toBeGreaterThan(0)
    expect(preview.prompt).toBe(input)
    expect(preview.changes).toEqual([])
  }
})

test('a speaking role without a paired subject label must be marked by the user rather than inferred from its name', () => {
  const input = prompt().replace('<Subject 4> (S4) 说', '刘猛说')
  const preview = buildRoleBindingPreview(input, resolved().bindings)
  expect(preview.issues.join(' ')).toContain('请在分镜与对白中为“刘猛”标注')
  expect(preview.prompt).toBe(input)
})

test('declared opening order must agree with the first explicit speaker appearances across the whole video', () => {
  const bindings = resolved().bindings
  bindings[0] = { ...bindings[0], speakerNumber: 2 }
  bindings[1] = { ...bindings[1], speakerNumber: 1 }
  const input = prompt()
  const preview = buildRoleBindingPreview(input, bindings)
  expect(preview.issues.join(' ')).toContain('首次出现的说话角色顺序不一致')
  expect(preview.prompt).toBe(input)
})

test('unmapped narration or another subject cannot silently collide with the newly assigned speakers', () => {
  for (const extra of ['\n旁白 (S1) 说：<d>[Chinese] 一切开始了。</d>', '\n<Subject 8> (S1) 说：<d>[Chinese] 停下！</d>']) {
    const sections = parseH3Prompt(prompt()).sections
    sections.detailed_description += extra
    const input = serializeH3Prompt(sections)
    const preview = buildRoleBindingPreview(input, resolved().bindings)
    expect(preview.issues.join(' ')).toMatch(/未对应/)
    expect(preview.prompt).toBe(input)
  }
})

test('a non-speaking role with an existing speaker label must be corrected explicitly', () => {
  const bindings = resolved(false).bindings
  delete bindings[2].speakerNumber
  const preview = buildRoleBindingPreview(prompt(false), bindings)
  expect(preview.issues.join(' ')).toContain('设置为不说话')
})

test('complex or repeated character and audio definitions are not overwritten by guessed parsing', () => {
  const originals = [
    prompt().replace('<Subject 1> 是 <Picture 7>', '<Subject 1> 与 <Subject 2> 是 <Picture 7>'),
    prompt().replace('额头微汗，攥着红色医院催缴单。', '额头微汗。\n手里攥着催缴单。'),
    prompt().replace('<Subject 7> 是', '<Subject 1> 另一个定义。\n<Subject 7> 是'),
    prompt().replace('Worried, steady male voice.', 'Also copy the complete soundtrack and background music.'),
    prompt().replace('<Audio 1> is the voice-timbre reference for <Subject 1>', '<Audio 1> is the voice-timbre reference for <Subject 1> and <Subject 2>'),
  ]
  for (const input of originals) {
    const preview = buildRoleBindingPreview(input, resolved().bindings)
    expect(preview.issues.length).toBeGreaterThan(0)
    expect(preview.prompt).toBe(input)
  }
})

test('changing a voice reference cannot orphan an audio use in another section', () => {
  const sections = parseH3Prompt(prompt()).sections
  sections.overall_soundscape += '继续使用 <Audio 1> 的环境声。'
  const bindings = resolved().bindings
  delete bindings[0].audioNumber
  const input = serializeH3Prompt(sections)
  const preview = buildRoleBindingPreview(input, bindings)
  expect(preview.issues.join(' ')).toContain('其他段落仍有引用')
  expect(preview.prompt).toBe(input)
})

test('binding resolution and prompt preview leave original profiles, sources and assignment parameters unchanged', () => {
  const values = { roles: structuredClone(roles), selections: assignments(), pictures: structuredClone(pictures), audios: structuredClone(audios) }
  const before = structuredClone(values)
  const resolution = resolveRoleBindings(values.roles, values.selections, values.pictures, values.audios, true, 3)
  buildRoleBindingPreview(prompt(), resolution.bindings)
  expect(values).toEqual(before)
})

import { expect, test } from '@playwright/test'
import { audioReferenceTokens, buildAudioReferenceRepairPreview, type AudioReferenceRepairTarget } from '../src/lib/audio-reference-repair'
import { parseH3Prompt, serializeH3Prompt, type H3PromptSections } from '../src/lib/h3-prompt'

function ballSections(): H3PromptSections {
  return {
    subject_definitions: '<Subject 1> 是 <Picture 1> 中的青年。\n<Subject 2> 是 <Picture 2> 中的执法灵球。\n@已移除音频1 is the voice-timbre reference for <Subject 2> (S2). Crisp, energetic high-pitched mechanical-cute electronic voice, snappy broadcast cadence with urgent robotic clarity.',
    summary: '[reference generation] + [audio reference] 十五秒三镜，灵球最后播报。',
    retention_analysis: '<Subject 2> (appears in [Shot 3]): fully_preserved - 青铜球和金色云纹。\n@已移除音频1 ([Shot 3] 对白): fully_copy - <Subject 2> 警报播报音色与节奏完全跟随 @已移除音频1。',
    detailed_description: '[Shot 3] <Subject 2> (S2) 参考 @已移除音频1 的音色，急促播报：<d>[Chinese] 警报！无牌飞剑、严重超载！\r\n保留这行：<Audio 9> 和 @已移除音频8。</d>',
    overall_soundscape: '机械蜂鸣和清晰中文播报，无背景音乐。',
    non_diegetic_music: 'N/A',
  }
}
const lines = (text: string) => [...text.matchAll(/<d(?:\s[^>]*)?>[\s\S]*?(?:<\/d\s*>|$)/gi)].map(match => match[0])

test('audio tokens distinguish removed identities and combine native/local slots without reading dialogue', () => {
  expect(audioReferenceTokens('<Audio 1> @音频1 @已移除音频1 < audio 3 > <d>[Chinese] @已移除音频7 <Audio 8></d>')).toEqual([
    { key: 'audio:1', number: 1, removed: false, tokens: ['<Audio 1>', '@音频1'], count: 2 },
    { key: 'removed:1', number: 1, removed: true, tokens: ['@已移除音频1'], count: 1 },
    { key: 'audio:3', number: 3, removed: false, tokens: ['< audio 3 >'], count: 1 },
  ])
})

test('an explicit current-audio repair replaces every original token simultaneously and keeps dialogue byte-for-byte', () => {
  const original = '<Audio 1> @音频2 @已移除音频1 <Audio 2> <d>[Chinese] <Audio 1> @已移除音频1</d>'
  const preview = buildAudioReferenceRepairPreview(original, { 'audio:1': 2, 'audio:2': 1, 'removed:1': 3 }, [1, 2, 3])
  expect(preview.issues).toEqual([])
  expect(preview.prompt).toBe('<Audio 2> <Audio 1> <Audio 3> <Audio 1> <d>[Chinese] <Audio 1> @已移除音频1</d>')
  expect(lines(preview.prompt)).toEqual(lines(original))
})

test('the real ball-shaped draft converts voice definitions and removes copy claims without changing images, roles or dialogue', () => {
  const original = serializeH3Prompt(ballSections())
  const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [])
  expect(preview.issues).toEqual([])
  const parsed = parseH3Prompt(preview.prompt)
  expect(parsed.sections.subject_definitions).toContain('<Subject 2> 是 <Picture 2> 中的执法灵球。声音由模型原生生成：Crisp, energetic high-pitched mechanical-cute electronic voice')
  expect(parsed.sections.subject_definitions).toContain('<Subject 1> 是 <Picture 1> 中的青年。')
  expect(parsed.sections.summary).not.toContain('audio reference')
  expect(parsed.sections.summary).toContain('[reference generation]')
  expect(parsed.sections.retention_analysis).not.toContain('fully_copy')
  expect(parsed.sections.retention_analysis).toContain('fully_preserved - 青铜球和金色云纹。')
  expect(parsed.sections.detailed_description).toContain('<Subject 2> (S2) 使用模型原生生成的声音，急促播报：')
  expect(lines(preview.prompt)).toEqual(lines(original))
  expect(audioReferenceTokens(preview.prompt)).toEqual([])
})

test('mixed uploaded and native voices retain the audio-reference summary flag', () => {
  const sections = ballSections()
  sections.subject_definitions += '\n<Audio 2> is the voice-timbre reference for <Subject 1> (S1). Calm male voice.'
  const preview = buildAudioReferenceRepairPreview(serializeH3Prompt(sections), { 'removed:1': 'generated' }, [2])
  expect(preview.issues).toEqual([])
  expect(parseH3Prompt(preview.prompt).sections.summary).toContain('[audio reference]')
  expect(audioReferenceTokens(preview.prompt).map(source => source.number)).toEqual([2])
})

test('combined audio metadata and Chinese voice definitions can be converted', () => {
  const sections = ballSections()
  sections.subject_definitions = '<Subject 2> 是 <Picture 2> 中的灵球。\n<Audio 1> 是 <Subject 2> (S2) 的音色参考。清脆的机械电子声。'
  sections.summary = '[reference generation + audio reference] 十五秒。'
  sections.retention_analysis = '<Subject 2>: fully_preserved - 外观不变。'
  sections.detailed_description = '<Subject 2> (S2) 使用 <Audio 1> 的音色说：<d>[Chinese] 警报。</d>'
  const preview = buildAudioReferenceRepairPreview(serializeH3Prompt(sections), { 'audio:1': 'generated' }, [])
  expect(preview.issues).toEqual([])
  expect(preview.prompt).toContain('声音由模型原生生成：清脆的机械电子声。')
  expect(parseH3Prompt(preview.prompt).sections.summary).toBe('[reference generation] 十五秒。')
})

test('unselected valid references remain unchanged while invalid references never silently revive', () => {
  expect(buildAudioReferenceRepairPreview('<Audio 1>', {}, [1])).toEqual({ prompt: '<Audio 1>', issues: [], changes: [] })
  const removed = buildAudioReferenceRepairPreview('@已移除音频1', {}, [1])
  expect(removed.prompt).toBe('@已移除音频1')
  expect(removed.issues.join(' ')).toContain('仍未修复')
  expect(buildAudioReferenceRepairPreview('<Audio 2>', {}, [1]).issues.join(' ')).toContain('没有对应参考音频')
})

test('missing, malformed and stale mapping targets return the original text atomically', () => {
  const original = '<Audio 1> and @已移除音频2'
  const mappings: Record<string, AudioReferenceRepairTarget>[] = [{ 'audio:1': 0 }, { 'audio:1': 1.5 }, { 'audio:1': Number.NaN }, { 'audio:1': 3 }, { 'audio:9': 1 }]
  for (const mapping of mappings) {
    const preview = buildAudioReferenceRepairPreview(original, mapping, [1, 2])
    expect(preview.issues.length).toBeGreaterThan(0)
    expect(preview.prompt).toBe(original)
    expect(preview.changes).toEqual([])
  }
  expect(buildAudioReferenceRepairPreview('<Audio 0>', {}, [1]).issues.join(' ')).toContain('编号不正确')
})

test('plain or incomplete native conversion is refused without altering words', () => {
  for (const original of ['Use <Audio 1> for this voice.', 'subject_definitions:\n<Audio 1> is the voice-timbre reference for <Subject 1> (S1). Clear voice.']) {
    const preview = buildAudioReferenceRepairPreview(original, { 'audio:1': 'generated' }, [])
    expect(preview.issues.length).toBeGreaterThan(0)
    expect(preview.prompt).toBe(original)
  }
})

test('multi-role, multi-file and music-purpose conversions are refused with original words intact', () => {
  for (const definition of [
    '@已移除音频1 is the voice-timbre reference for <Subject 1> and <Subject 2>. Clear voices.',
    '@已移除音频1 and <Audio 2> are the voice-timbre references for <Subject 2>. Clear voice.',
    '@已移除音频1 is the soundtrack for <Subject 2>.',
  ]) {
    const sections = ballSections(); sections.subject_definitions = definition
    const original = serializeH3Prompt(sections)
    const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [2])
    expect(preview.issues.length).toBeGreaterThan(0)
    expect(preview.prompt).toBe(original)
  }
})

test('spoken lines and their multiline audio-looking literals are never removed as retention metadata', () => {
  const sections = ballSections()
  sections.retention_analysis += '\n<d>[Chinese] 下面是原台词：\n@已移除音频1 reference voice for <Subject 2>\n最后一行。</d>'
  const original = serializeH3Prompt(sections)
  const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [])
  expect(preview.issues).toEqual([])
  expect(lines(preview.prompt)).toEqual(lines(original))
})

test('native voice conversion requires one unambiguous single-line subject definition', () => {
  for (const definition of [
    '<Subject 1> 是 <Picture 1> 中的青年。',
    '<Subject 2> 是 <Picture 2> 中的灵球。\n<Subject 2> 也是另一个灵球。',
    '<Subject 2> 是 <Picture 2> 中的灵球。\n\n这行仍在补充它的外观。',
    '<Subject 2> 是 <Picture 2> 中的灵球；<Subject 1> 是青年。',
  ]) {
    const sections = ballSections()
    sections.subject_definitions = `${definition}\n@已移除音频1 is the voice-timbre reference for <Subject 2> (S2). Crisp voice.`
    const original = serializeH3Prompt(sections)
    const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [])
    expect(preview.issues.join(' ')).toContain('唯一单行人物定义')
    expect(preview.prompt).toBe(original)
  }
})

test('a role with two separate voice files must be resolved manually before native conversion', () => {
  const sections = ballSections()
  sections.subject_definitions += '\n<Audio 2> is the voice-timbre reference for <Subject 2> (S2). A different voice.'
  const original = serializeH3Prompt(sections)
  const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [2])
  expect(preview.issues.join(' ')).toContain('一份音色定义')
  expect(preview.prompt).toBe(original)
})

test('a music or sound-effect reference never becomes a generated character voice silently', () => {
  const sections = ballSections()
  sections.overall_soundscape += '\n使用 @已移除音频1 作为环境声和金属音效。'
  const original = serializeH3Prompt(sections)
  const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [])
  expect(preview.issues.join(' ')).toContain('配乐/环境音')
  expect(preview.prompt).toBe(original)
})

test('an unclosed spoken dialogue is retained and conversion refuses an incomplete six-section structure', () => {
  const original = serializeH3Prompt(ballSections()).replace('</d>', '')
  const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [])
  expect(preview.issues.length).toBeGreaterThan(0)
  expect(preview.prompt).toBe(original)
})

test('retention rows containing untagged quoted speech cannot be discarded as a voice-only reference', () => {
  const sections = ballSections()
  sections.retention_analysis += '\n@已移除音频1: fully_copy - <Subject 2> 的音色清脆，原台词：“警报，快停车！”'
  const original = serializeH3Prompt(sections)
  const preview = buildAudioReferenceRepairPreview(original, { 'removed:1': 'generated' }, [])
  expect(preview.issues.join(' ')).toContain('不是独立音色参考项')
  expect(preview.prompt).toBe(original)
})

import { expect, test } from '@playwright/test'
import {
  emptyH3PromptSections,
  H3_PROMPT_FIELDS,
  parseH3Prompt,
  pictureReferenceOrdinals,
  remapPictureReferences,
  serializeH3Prompt,
  validateH3Prompt,
  type H3PromptSections,
} from '../src/lib/h3-prompt'

function completeSections(): H3PromptSections {
  return {
    subject_definitions: '<Subject 1> 来自 <Picture 1>，生成沉稳的青年男声。\n<Subject 7> 来自 <Picture 5>。',
    summary: '[reference generation] 十五秒，三个镜头，由H3生成对白。',
    retention_analysis: '<Subject 1>: fully_preserved - 保持外貌和服装。',
    detailed_description: '[Shot 1] <Subject 1> (S1) 说，<d>[Chinese] 我回来了。\n请保留这个换行和标点！</d>\n[Shot 2] At 00:05.000, 镜头切到门口。',
    overall_soundscape: '开门声和脚步声，不盖过人声。',
    non_diegetic_music: 'N/A',
  }
}

test('a complete native-sound prompt round-trips all six sections and exact dialogue without requiring an audio reference', () => {
  const sections = completeSections()
  const text = serializeH3Prompt(sections)
  const parsed = parseH3Prompt(text)
  expect(parsed.kind).toBe('structured')
  expect(parsed.issues).toEqual([])
  expect(parsed.sections).toEqual(sections)
  expect(serializeH3Prompt(parsed.sections)).toBe(text)
  expect(validateH3Prompt(parsed.sections)).toEqual([])
  expect(text).not.toContain('<Audio')
  expect(H3_PROMPT_FIELDS.map(field => field.key)).toEqual([
    'subject_definitions', 'summary', 'retention_analysis',
    'detailed_description', 'overall_soundscape', 'non_diegetic_music',
  ])
})

test('plain text remains intact in the detailed section and only empty sections need completing', () => {
  const text = '  人物走进门口。\n<Subject 1> (S1) 说：<d>[Chinese] 我回来了。</d>\n'
  const parsed = parseH3Prompt(text)
  expect(parsed).toMatchObject({ kind: 'plain', issues: [] })
  expect(parsed.sections.detailed_description).toBe(text)
  expect(validateH3Prompt(parsed.sections)).toHaveLength(5)
  expect(validateH3Prompt(parsed.sections)).not.toContain('分镜与对白不能为空。')
  expect(parseH3Prompt(' \n\t')).toEqual({ kind: 'empty', sections: emptyH3PromptSections(), issues: [] })
})

test('imports accept a whole text code fence and same-line field values while preserving embedded line endings', () => {
  const sections = completeSections()
  sections.detailed_description = '<d>[Chinese] 第一行。\r\n第二行！</d>'
  const text = serializeH3Prompt(sections).replace('summary:\n', 'summary: ')
  const parsed = parseH3Prompt('```text\n' + text + '\n```')
  expect(parsed.issues).toEqual([])
  expect(parsed.sections).toEqual(sections)
})

test('a malformed import reports duplicate fields, unassigned preface and unknown sections without discarding their words', () => {
  const text = '请保留这一行前言。\n' + serializeH3Prompt(completeSections()) + '\n\nsummary:\n另一份概要不能覆盖原文。\n\nvoice_settings:\n此处还有额外声线要求。'
  const parsed = parseH3Prompt(text)
  expect(parsed.issues.join(' ')).toContain('标题重复')
  expect(parsed.issues.join(' ')).toContain('未归属内容')
  expect(parsed.issues.join(' ')).toContain('voice_settings')
  const recovered = serializeH3Prompt(parsed.sections)
  expect(recovered).toContain('请保留这一行前言。')
  expect(recovered).toContain('[reference generation] 十五秒，三个镜头，由H3生成对白。')
  expect(recovered).toContain('另一份概要不能覆盖原文。')
  expect(recovered).toContain('voice_settings:\n此处还有额外声线要求。')
})

test('field-like words inside dialogue are preserved as spoken content, not parsed as section headings', () => {
  const sections = completeSections()
  sections.detailed_description = '<d>[Chinese] 请念出下面两行：\nsummary: 这是原台词。\nvoice_settings: 这也是原台词。</d>'
  const parsed = parseH3Prompt(serializeH3Prompt(sections))
  expect(parsed.issues).toEqual([])
  expect(parsed.sections).toEqual(sections)
})

test('missing and reordered fields are distinguishable from complete ordered six-section input', () => {
  const parsed = parseH3Prompt('summary: 片段概要\n\nsubject_definitions: 人物定义')
  expect(parsed.issues.join(' ')).toContain('字段顺序')
  expect(validateH3Prompt(parsed.sections)).toEqual([
    '保留要求不能为空。', '分镜与对白不能为空。',
    '环境与动作声音不能为空。', '背景音乐不能为空。',
  ])
})

test('global picture references map simultaneously to local upload slots without renumbering subjects, speakers or audio', () => {
  const prompt = '<Subject 7> 来自 <Picture 7>；<Subject 5> 来自 <Picture 5>。\n<Subject 7> (S4) 参考 <Audio 1>，再看 @图片7 与 @图片5。'
  expect(remapPictureReferences(prompt, { 7: 5, 5: 1 })).toBe('<Subject 7> 来自 <Picture 5>；<Subject 5> 来自 <Picture 1>。\n<Subject 7> (S4) 参考 <Audio 1>，再看 @图片5 与 @图片1。')
  expect(remapPictureReferences('<Picture 1> 与 <Picture 2>', { 1: 2, 2: 1 })).toBe('<Picture 2> 与 <Picture 1>')
  expect(remapPictureReferences('<Picture 0> 与 @图片0，保留 <Picture 10>', { 0: 1 })).toBe('<Picture 1> 与 @图片1，保留 <Picture 10>')
})

test('mapping preserves dialogue verbatim and exposes only real outside-dialogue picture references', () => {
  const prompt = '<Picture 7> 与 @图片0。<d>[Chinese] 原话是 <Picture 7> 和 @图片0。</d>\n<Subject 7> (S1) 回看 <Picture 5>。'
  const mapped = remapPictureReferences(prompt, { 7: 2, 0: 1, 5: 3 })
  expect(mapped).toBe('<Picture 2> 与 @图片1。<d>[Chinese] 原话是 <Picture 7> 和 @图片0。</d>\n<Subject 7> (S1) 回看 <Picture 3>。')
  expect(pictureReferenceOrdinals(prompt)).toEqual([0, 5, 7])
  expect(pictureReferenceOrdinals('<Subject 7> <Audio 3> <d>[Chinese] <Picture 8></d>')).toEqual([])
  expect(remapPictureReferences('<Picture 7> <d>[Chinese] <Picture 7>', { 7: 1 })).toBe('<Picture 1> <d>[Chinese] <Picture 7>')
})

test('invalid mapping destinations fail before changing the text', () => {
  for (const mapping of [{ 7: 0 }, { 7: -1 }, { 7: 1.5 }, { 7: Number.NaN }, { 7: Number.POSITIVE_INFINITY }]) {
    expect(() => remapPictureReferences('<Picture 7>', mapping)).toThrow('本次上传编号')
  }
})

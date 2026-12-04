import { expect, test } from '@playwright/test'
import { audioMentionError, invalidateAudioMentions, invalidatePictureMentions, pictureMentionError, pictureMentionSegments, removeAudioMention, removePictureMention } from '../src/lib/prompt-mentions'

test('removing a reference invalidates that mention and keeps other mentions attached to their original images', () => {
  const prompt = '以@图片1为人物，以@图片2为场景，保留@图片3中的车。'
  expect(removePictureMention(prompt, 0)).toBe('以@已移除图片1为人物，以@图片1为场景，保留@图片2中的车。')
  expect(pictureMentionError(removePictureMention(prompt, 0), [1, 2])).toContain('图片已移除')
  expect(removePictureMention('使用@图片2的场景', 0)).toBe('使用@图片1的场景')
  expect(pictureMentionError(removePictureMention('使用@图片2的场景', 0), [1])).toBe('')
})

test('first and last frame slots keep their identity while mode replacement invalidates every picture mention', () => {
  expect(removePictureMention('@图片1到@图片2的变化', 0, false)).toBe('@已移除图片1到@图片2的变化')
  expect(invalidatePictureMentions('@图片1到@图片2的变化')).toBe('@已移除图片1到@已移除图片2的变化')
  expect(pictureMentionError('使用@图片2', [2])).toBe('')
  expect(pictureMentionError('使用@图片1', [2])).toContain('没有对应图片')
})

test('picture mentions are validated as whole ordinals while ordinary at-sign text remains untouched', () => {
  expect(removePictureMention('@图片1与@图片10', 0)).toBe('@已移除图片1与@图片9')
  expect(pictureMentionError('@图片10', [1])).toContain('@图片10')
  expect(pictureMentionError('联系user@example.test，@林峰看向远方', [])).toBe('')
})

test('picture highlighting preserves exact text, full ordinals and sparse frame identities', () => {
  const original = '联系user@example.test，@林峰看向@图片2，保留@图片10与@已移除图片1。\n@图片1\n@'
  const segments = pictureMentionSegments(original, ['@图片2'])
  expect(segments.map(segment => segment.text).join('')).toBe(original)
  expect(segments.filter(segment => segment.state !== 'text').map(({ text, state }) => ({ text, state }))).toEqual([
    { text: '@图片2', state: 'reference' },
    { text: '@图片10', state: 'invalid' },
    { text: '@已移除图片1', state: 'invalid' },
    { text: '@图片1', state: 'invalid' },
  ])
  expect(pictureMentionSegments('', [])).toEqual([])
  expect(pictureMentionSegments('正文\n\t@ @人物 user@example.test', []).every(segment => segment.state === 'text')).toBe(true)
})

test('native picture references retain image identity after removal and reject missing or malformed slots', () => {
  expect(removePictureMention('<Picture 1> 与 <Picture 2> 和 @图片3', 0)).toBe('@已移除图片1 与 <Picture 1> 和 @图片2')
  expect(removePictureMention('<Picture 1> 到 <Picture 2>', 0, false)).toBe('@已移除图片1 到 <Picture 2>')
  expect(pictureMentionError('<Picture 7>', [1, 2, 3, 4])).toContain('没有对应图片')
  for (const marker of ['<Picture 0>', '<Picture -1>', '<Picture x>', '<Picture>', '@图片0', '@图片-1']) expect(pictureMentionError(marker, [1])).toContain('编号不正确')
  expect(pictureMentionError('<picture 2>', [2])).toBe('')
  expect(removePictureMention('< Picture 2>', 0)).toBe('<Picture 1>')
  expect(invalidatePictureMentions('< Picture 2>')).toBe('@已移除图片2')
})

test('audio references track actual slots independently from role numbers', () => {
  expect(audioMentionError('<Subject 4> 使用 <Audio 3>，@音频1', [1, 2, 3], 3)).toBe('')
  expect(audioMentionError('<Audio 4>', [1, 2, 3], 3)).toContain('最多 3 个')
  expect(audioMentionError('<Audio 1>', [], 3)).toContain('没有对应参考音频')
  expect(audioMentionError('<Audio 1>', [], 0)).toContain('不支持参考音频')
  for (const marker of ['<Audio 0>', '<Audio -1>', '<Audio x>', '<Audio>', '@音频0', '@音频-1']) expect(audioMentionError(marker, [1], 3)).toContain('编号不正确')
  const removed = removeAudioMention('<Audio 1>、<Audio 2>、@音频3', 1)
  expect(removed).toBe('<Audio 1>、@已移除音频2、@音频2')
  expect(audioMentionError(removed, [1, 2], 3)).toContain('音频已移除')
  expect(invalidateAudioMentions('<Audio 1> 与 @音频2')).toBe('@已移除音频1 与 @已移除音频2')
  expect(removeAudioMention('< Audio 2>', 0)).toBe('<Audio 1>')
  expect(invalidateAudioMentions('< Audio 2>')).toBe('@已移除音频2')
})

test('native picture and audio highlighting preserve source text and distinguish unavailable slots', () => {
  const text = '<Subject 4> 使用 <Audio 3>，场景是 <Picture 2>；缺少 <Audio 2>。'
  const segments = pictureMentionSegments(text, ['<Audio 3>', '@图片2'])
  expect(segments.map(segment => segment.text).join('')).toBe(text)
  expect(segments.filter(segment => segment.state !== 'text').map(({ text, state }) => ({ text, state }))).toEqual([
    { text: '<Audio 3>', state: 'reference' },
    { text: '<Picture 2>', state: 'reference' },
    { text: '<Audio 2>', state: 'invalid' },
  ])
  expect(pictureMentionSegments('< Audio 3> 与 < Picture 2>', ['<Audio 3>', '@图片2']).filter(segment => segment.state === 'reference')).toHaveLength(2)
})

test('audio removal preserves dialogue while reserved markers remain blocked by reference validation', () => {
  const dialogue = '<d>[Chinese] <Audio 7>、@音频2和@已移除音频1都是我说出的文字。</d>'
  expect(audioMentionError(dialogue, [], 0)).toContain('音频已移除')
  expect(removeAudioMention(`<Audio 1> ${dialogue}`, 0)).toBe(`@已移除音频1 ${dialogue}`)
  expect(invalidateAudioMentions(`<Audio 1> ${dialogue}`)).toBe(`@已移除音频1 ${dialogue}`)
  expect(audioMentionError(`@已移除音频1 ${dialogue}`, [1], 3)).toContain('音频已移除')
})

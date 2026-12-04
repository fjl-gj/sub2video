import { expect, test } from '@playwright/test'
import { createVideoTaskTitle, displayTaskTitle } from '../src/lib/task-title'

const prompt = [
  'subject_definitions:',
  '<Subject 1> 是 <Picture 1> 中的林峰，保留外貌和服装。',
  'summary: [reference generation] 十五秒、三个镜头，林峰低声自语。',
  'retention_analysis: 保留人物造型。',
  'detailed_description: <Subject 1> (S1) 说：<d>[Chinese] 我回来了。</d>',
  'overall_soundscape: 脚步声和自然对白。',
  'non_diegetic_music: N/A',
].join('\n')

test('new structured video titles use the actual mode and duration without inventing a story name', () => {
  expect(createVideoTaskTitle(prompt, '多图生成视频', 15)).toBe('多图视频 · 15秒')
  expect(createVideoTaskTitle(prompt, '多图参考', 15)).toBe('多图视频 · 15秒')
  expect(createVideoTaskTitle(prompt, '首尾帧', 10)).toBe('首尾帧视频 · 10秒')
  expect(createVideoTaskTitle(prompt, '首尾帧生成视频', 10)).toBe('首尾帧视频 · 10秒')
  expect(createVideoTaskTitle(prompt, '文生视频', 5)).toBe('文生视频 · 5秒')
})

test('plain video prompts retain the existing trim and 36 UTF-16 unit truncation contract', () => {
  const plain = '  😀原来的自然语言提示词保持原样。'.repeat(5) + '  '
  expect(createVideoTaskTitle(plain, '多图生成视频', 15)).toBe(plain.trim().slice(0, 36))
  expect(createVideoTaskTitle('  短提示词  ', '文生视频', 5)).toBe('短提示词')
})

test('old frontend titles matching exactly the structured prompt prefix receive a readable display label', () => {
  const task = { title: `  ${prompt.slice(0, 36)}  `, prompt, mode: '多图生成视频', duration: '15 秒', kind: 'video' as const }
  const original = { ...task }
  expect(displayTaskTitle(task)).toBe('多图视频 · 15秒')
  expect(task).toEqual(original)
})

test('old backend titles count Unicode code points rather than UTF-16 units when emoji occur', () => {
  const mixed = 'summary: 😀😀😀 English 中文对白依次展开。\nsubject_definitions: 林峰。'
  const title = Array.from(mixed).slice(0, 20).join('')
  expect(title.length).toBeGreaterThan(20)
  expect(displayTaskTitle({ title, prompt: mixed, mode: '多图生成视频', duration: '15秒' })).toBe('多图视频 · 15秒')
})

test('mixed language sections inside a whole Markdown fence use the same structured naming rule', () => {
  const fenced = '  ```text\r\n' + prompt.replace('subject_definitions:', 'SUBJECT_DEFINITIONS:').replace('十五秒', '15 seconds') + '\r\n```  '
  expect(createVideoTaskTitle(fenced, '多图生成视频', 15)).toBe('多图视频 · 15秒')
  expect(displayTaskTitle({ title: fenced.trim().slice(0, 36), prompt: fenced, mode: '多图生成视频', duration: '15 秒' })).toBe('多图视频 · 15秒')
})

test('custom titles remain completely intact even when they mention structural field names', () => {
  for (const title of ['  林峰在院角等消息  ', 'summary: 自己命名的片段', 'subject_definitions: 我选的标题']) {
    expect(displayTaskTitle({ title, prompt, mode: '多图生成视频', duration: '15 秒' })).toBe(title)
  }
})

test('a plain prompt prefix remains the task title and is not renamed from mode metadata', () => {
  const plain = '林峰阅读一张催缴单。提到 subject_definitions 只是普通句子，没有结构化标题。'
  const title = plain.slice(0, 36)
  expect(displayTaskTitle({ title, prompt: plain, mode: '多图生成视频', duration: '15 秒' })).toBe(title)
})

test('empty titles and missing durations use neutral labels without undefined seconds or summary extraction', () => {
  expect(displayTaskTitle({ title: '  ', prompt, mode: '多图生成视频', duration: '' })).toBe('多图视频')
  expect(displayTaskTitle({ mode: '首尾帧生成视频' })).toBe('首尾帧视频')
  expect(displayTaskTitle({ kind: 'image' })).toBe('图片创作')
  expect(displayTaskTitle({ kind: 'image', mode: '文生图', duration: '1 张' })).toBe('文生图 · 1张')
  expect(displayTaskTitle({ duration: '5 秒' })).toBe('视频创作 · 5秒')
  expect(createVideoTaskTitle(prompt, '多图生成视频', Number.NaN)).toBe('多图视频')
})

test('arbitrary shorter or longer structured prefixes do not match the two known automatic title contracts', () => {
  for (const title of [prompt.slice(0, 18), prompt.slice(0, 37), prompt.slice(0, 36) + ' 手动命名']) {
    expect(displayTaskTitle({ title, prompt, mode: '多图生成视频', duration: '15 秒' })).toBe(title)
  }
})

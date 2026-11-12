import { expect, test } from '@playwright/test'
import { invalidatePictureMentions, pictureMentionError, removePictureMention } from '../src/lib/prompt-mentions'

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

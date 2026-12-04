import { expect, test, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const picture = { name: 'character.png', mimeType: 'image/png', buffer: png }

function voice(name: string) {
  const buffer = Buffer.alloc(44 + 3200)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16000, 24)
  buffer.writeUInt32LE(32000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(3200, 40)
  return { name, mimeType: 'audio/wav', buffer }
}

const names = ['voice-1.wav', 'voice-2.wav', 'voice-3.wav']

async function setup(page: Page) {
  await mockApi(page)
  const audioUploads: string[] = []
  const imageUploads: string[] = []
  const estimates: Record<string, unknown>[] = []
  const tasks: Record<string, unknown>[] = []
  await page.route('**/api/v1/client/uploads/reference-audio', route => {
    const filename = /filename="([^"]+)"/.exec(route.request().postDataBuffer()?.toString() || '')?.[1] || ''
    audioUploads.push(filename)
    return route.fulfill({ status: 201, json: { id: `upl_voice_${audioUploads.length}`, fileName: filename } })
  })
  await page.route(/\/api\/v1\/client\/uploads$/, route => {
    imageUploads.push('character.png')
    return route.fulfill({ status: 201, json: { id: 'upl_character', fileName: 'character.png' } })
  })
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates.push(route.request().postDataJSON())
    return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } }, billing: { estimatedTotal: .18, currency: 'CNY', pricePerSecond: .03 } } })
  })
  await page.route(/\/api\/v1\/client\/tasks$/, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    tasks.push(route.request().postDataJSON())
    return route.fulfill({ status: 201, json: { task: { id: 'tsk_1' } } })
  })
  await page.goto('/app/create')
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await page.getByLabel('添加参考图', { exact: true }).setInputFiles(picture)
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
  const enabled = panel.getByRole('switch', { name: '自动生成音频', exact: true })
  await expect(enabled).toHaveAttribute('aria-disabled', 'false')
  await enabled.check()
  await expect(panel.getByLabel('参考音频（可选）', { exact: true })).toBeEnabled()
  return { panel, audioUploads, imageUploads, estimates, tasks }
}

async function savedAudios(page: Page) {
  return page.evaluate(userId => new Promise<{ names: string[]; prompt: string }>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(new Error('Could not open the saved draft'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onerror = () => { db.close(); reject(new Error('Could not read reference audios')) }
      read.onsuccess = () => {
        const value = read.result as { draft: { audios: (File | { name: string } | null)[]; prompt: string } } | undefined
        db.close()
        resolve({ names: value?.draft.audios?.map(audio => audio?.name || '') || [], prompt: value?.draft.prompt || '' })
      }
    }
  }), fixtureUser.id)
}

test('three ordered reference audios stay local through estimation and cancellation, then upload only on final confirmation', async ({ page }) => {
  const state = await setup(page)
  const input = state.panel.getByLabel('参考音频（可选）', { exact: true })
  await expect(input).toHaveAttribute('multiple', '')
  await input.setInputFiles(names.map(voice))
  await state.panel.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  const prompt = '<Subject 7> appears in <Picture 1>. Reference <Audio 1>, <Audio 2> and <Audio 3> in order.'
  await page.getByLabel('画面描述', { exact: true }).fill(prompt)
  await expect.poll(async () => (await savedAudios(page)).names).toEqual(names)
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  expect(state.audioUploads).toEqual([])
  expect(state.imageUploads).toEqual([])
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true })
  await confirmation.getByRole('button', { name: '继续编辑', exact: true }).click()
  expect(state.tasks).toEqual([])
  expect(state.audioUploads).toEqual([])
  expect(state.imageUploads).toEqual([])
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await confirmation.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(state.audioUploads).toEqual(names)
  expect(state.imageUploads).toEqual(['character.png'])
  expect(state.tasks).toHaveLength(1)
  expect(state.tasks[0]).toMatchObject({ prompt, generateAudio: true })
  expect(state.tasks[0].sourceMeta).toEqual({ refs: [{ type: 'upload', id: 'upl_character' }], audios: [{ type: 'upload', id: 'upl_voice_1' }, { type: 'upload', id: 'upl_voice_2' }, { type: 'upload', id: 'upl_voice_3' }] })
})

test('replacement keeps the selected audio number and removing a referenced audio requires repairing the prompt', async ({ page }) => {
  const state = await setup(page)
  await state.panel.getByLabel('参考音频（可选）', { exact: true }).setInputFiles(names.map(voice))
  await state.panel.getByLabel('替换参考音频 1', { exact: true }).setInputFiles(voice('replacement.wav'))
  await expect.poll(async () => (await savedAudios(page)).names).toEqual(['replacement.wav', names[1], names[2]])
  await state.panel.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  const inline = page.getByLabel('画面描述', { exact: true })
  await inline.fill('<Picture 1> uses <Audio 1> then <Audio 2> then <Audio 3>.')
  await page.getByRole('button', { name: '移除参考音频 2', exact: true }).click()
  await expect.poll(async () => (await savedAudios(page)).names).toEqual(['replacement.wav', names[2]])
  await expect(inline).toHaveValue('<Picture 1> uses <Audio 1> then @已移除音频2 then <Audio 2>.')
  await expect(page.getByRole('alert')).toContainText('音频已移除')
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await inline.fill('<Picture 1> uses <Audio 1> then <Audio 2>.')
  await page.getByRole('button', { name: '插入素材引用', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑画面描述', exact: true })
  await expect(editor.getByRole('option', { name: '引用<Audio 1>', exact: true })).toContainText('replacement.wav')
  await expect(editor.getByRole('option', { name: '引用<Audio 2>', exact: true })).toContainText(names[2])
  await expect(editor.getByRole('option', { name: '引用<Audio 3>', exact: true })).toHaveCount(0)
  await editor.getByRole('option', { name: '引用<Audio 2>', exact: true }).click()
  await editor.getByRole('button', { name: '应用提示词', exact: true }).click()
  await expect(inline).toHaveValue('<Picture 1> uses <Audio 1> then <Audio 2>.<Audio 2>')
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

test('missing or out-of-range raw picture and audio references block estimation before any upload or task', async ({ page }) => {
  const state = await setup(page)
  await state.panel.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  const inline = page.getByLabel('画面描述', { exact: true })
  for (const [prompt, reason] of [
    ['<Picture 7> walks toward the camera.', '没有对应图片'],
    ['<Picture 1> speaks using <Audio 4>.', '最多 3 个参考音频'],
    ['<Picture 1> speaks using <Audio 1>.', '没有对应参考音频'],
  ]) {
    await inline.fill(prompt)
    await expect(page.getByRole('alert')).toContainText(reason)
    await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  }
  expect(state.estimates).toEqual([])
  expect(state.audioUploads).toEqual([])
  expect(state.imageUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

test('selecting four audios reports the omitted file and preserves the first three in order', async ({ page }) => {
  const state = await setup(page)
  await state.panel.getByLabel('参考音频（可选）', { exact: true }).setInputFiles([...names, 'omitted.wav'].map(voice))
  await expect.poll(async () => (await savedAudios(page)).names).toEqual(names)
  await expect(page.getByText('当前模式最多 3 个参考音频，超出部分未加入。', { exact: true })).toBeVisible()
  await state.panel.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  for (const index of [1, 2, 3]) await expect(page.getByRole('button', { name: `移除参考音频 ${index}`, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '移除参考音频 4', exact: true })).toHaveCount(0)
  expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

test('refresh restores all three local audio files and native references without uploading them', async ({ page }) => {
  const state = await setup(page)
  await state.panel.getByLabel('参考音频（可选）', { exact: true }).setInputFiles(names.map(voice))
  await state.panel.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  const prompt = '<Picture 1> speaks with the timbre from <Audio 3>.'
  await page.getByLabel('画面描述', { exact: true }).fill(prompt)
  await expect.poll(() => savedAudios(page)).toEqual({ names, prompt })
  await page.reload()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(prompt)
  for (const index of [1, 2, 3]) await expect(page.getByRole('button', { name: `移除参考音频 ${index}`, exact: true })).toBeVisible()
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  for (const index of [1, 2, 3]) await expect(state.panel.getByLabel(`替换参考音频 ${index}`, { exact: true })).toBeEnabled()
  await state.panel.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

test('visual review keeps three reference audio controls reachable in the preference panel', async ({ page }, info) => {
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  const state = await setup(page)
  await state.panel.getByLabel('参考音频（可选）', { exact: true }).setInputFiles(names.map(voice))
  const close = state.panel.getByRole('button', { name: '收起创作偏好', exact: true })
  const heading = state.panel.getByRole('heading', { name: '创作偏好', exact: true })
  await info.attach('initial-audio-preference-bounds', { body: JSON.stringify(await state.panel.evaluate(element => {
    const box = element.getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight }
  })), contentType: 'application/json' })
  const initialScreenshot = info.outputPath('three-reference-audios-initial.png')
  await page.screenshot({ path: initialScreenshot, animations: 'disabled' })
  await info.attach('three-reference-audios-initial', { path: initialScreenshot, contentType: 'image/png' })
  await expect.poll(() => state.panel.evaluate(element => {
    const box = element.getBoundingClientRect()
    return box.top >= 8 && box.bottom <= window.innerHeight - 8 && box.left >= 8 && box.right <= window.innerWidth - 8
  })).toBe(true)
  for (const index of [1, 2, 3]) {
    const replacement = state.panel.getByLabel(`替换参考音频 ${index}`, { exact: true })
    await replacement.scrollIntoViewIfNeeded()
    await expect(replacement).toBeVisible()
    await expect(replacement).toBeEnabled()
    const panelBox = (await state.panel.boundingBox())!
    const inputBox = (await replacement.boundingBox())!
    expect(inputBox.y).toBeGreaterThanOrEqual(panelBox.y)
    expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height)
  }
  await state.panel.locator('.creation-preferences-body').evaluate(element => { element.scrollTop = element.scrollHeight })
  for (const control of [heading, close]) {
    await expect(control).toBeVisible()
    const box = (await control.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(8)
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height - 8)
  }
  await expect(state.panel.getByLabel('参考音频（可选）', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.evaluate(() => document.fonts.ready)
  const screenshot = info.outputPath('three-reference-audios.png')
  await page.screenshot({ path: screenshot, animations: 'disabled' })
  await info.attach('three-reference-audios', { path: screenshot, contentType: 'image/png' })
  await expect(page).toHaveScreenshot('create-three-reference-audios.png', { animations: 'disabled' })
  await close.click()
  await expect(state.panel).not.toBeVisible()
  expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

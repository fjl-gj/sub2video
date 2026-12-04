import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const labels = ['人物与素材定义', '片段概要', '保留要求', '分镜与对白', '环境与动作声音', '背景音乐'] as const
const keys = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'] as const
const originalDialogue = '<d>[Chinese] 我回来了。先别关门！</d>'

function sections(picture = 1, audio = false) {
  return [
    `<Subject 1> 是 <Picture 1> 中的男子。<Subject 7> 是 <Picture ${picture}> 中的门口环境。${audio ? '\n<Audio 1> is the voice-timbre reference for <Subject 1> (S1).' : '\n由H3生成沉稳清晰的青年男声，不上传参考音频。'}`,
    '[reference generation] 五秒单镜头，男子推门后说话，保留中文对白。',
    '<Subject 1>: fully_preserved - 保持外貌和服装。<Subject 7>: fully_preserved - 保持门的位置。',
    `[Shot 1] 固定中景，男子推门后停下，<Subject 1> (S1) 用自然中文说：${originalDialogue}`,
    '门轴轻响，接着是两次脚步声；环境安静，不盖过人声。',
    'N/A',
  ]
}

function prompt(picture = 1, audio = false) {
  return sections(picture, audio).map((value, index) => `${keys[index]}:\n${value}`).join('\n\n')
}

function dialogue(text: string) {
  return [...text.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0])
}

async function setup(page: Page, imageCount = 1, enableAudio = true) {
  await mockApi(page)
  const imageUploads: string[] = []
  const audioUploads: string[] = []
  const estimates: Record<string, unknown>[] = []
  const tasks: Record<string, unknown>[] = []
  await page.route(/\/api\/v1\/client\/uploads$/, route => {
    const fileName = /filename="([^"]+)"/.exec(route.request().postDataBuffer()?.toString() || '')?.[1] || ''
    imageUploads.push(fileName)
    return route.fulfill({ status: 201, json: { id: `upl_picture_${imageUploads.length}`, fileName } })
  })
  await page.route('**/api/v1/client/uploads/reference-audio', route => {
    audioUploads.push('unexpected-audio-upload')
    return route.fulfill({ status: 201, json: { id: 'upl_unexpected_audio' } })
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
  await expect(page.getByRole('button', { name: '按 H3 规范填写', exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles(Array.from({ length: imageCount }, (_, index) => ({ name: index === 4 ? '环境.png' : `角色${index + 1}.png`, mimeType: 'image/png', buffer: png })))
  await expect(page.getByRole('button', { name: '按 H3 规范填写', exact: true })).toBeEnabled()
  if (enableAudio) {
    await page.getByRole('button', { name: '创作偏好', exact: true }).click()
    const panel = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
    await panel.getByRole('switch', { name: '自动生成音频', exact: true }).check()
    await expect(panel.getByLabel('参考音频（可选）', { exact: true })).toBeEnabled()
    await panel.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  }
  return { imageUploads, audioUploads, estimates, tasks }
}

async function openEditor(page: Page, value?: string) {
  if (value !== undefined) await page.getByLabel('画面描述', { exact: true }).fill(value)
  await page.getByRole('button', { name: '按 H3 规范填写', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'H3 多图提示词规范', exact: true })
  await expect(editor).toBeVisible()
  return editor
}

async function savedPrompt(page: Page) {
  return page.evaluate(userId => new Promise<string>((resolve, reject) => {
    const open = indexedDB.open('sub2video-react-drafts', 1)
    open.onerror = () => reject(new Error('Could not open the saved draft'))
    open.onsuccess = () => {
      const db = open.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onerror = () => { db.close(); reject(new Error('Could not read the saved draft')) }
      read.onsuccess = () => {
        const row = read.result as { draft: { prompt: string } } | undefined
        db.close()
        resolve(row?.draft.prompt || '')
      }
    }
  }), fixtureUser.id)
}

async function preview(editor: Locator) {
  await editor.getByRole('tab', { name: '提交预览', exact: true }).click()
  return editor.getByLabel('合并后的完整提示词', { exact: true }).inputValue()
}

test('six-section editing keeps dialogue, applies only after confirmation, and survives refresh', async ({ page }) => {
  const state = await setup(page)
  const original = prompt()
  const editor = await openEditor(page, original)
  for (const [index, label] of labels.entries()) await expect(editor.getByLabel(label, { exact: true })).toHaveValue(sections()[index])
  await editor.getByLabel('片段概要', { exact: true }).fill('五秒单镜头，推门后自然停顿再说话。')
  const merged = await preview(editor)
  expect(dialogue(merged)).toEqual(dialogue(original))
  expect(merged).toContain('五秒单镜头，推门后自然停顿再说话。')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
  expect(state.estimates).toEqual([])
  expect(state.imageUploads).toEqual([])
  expect(state.tasks).toEqual([])
  await editor.getByRole('button', { name: '应用六段提示词', exact: true }).click()
  await expect(editor).not.toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(merged)
  await expect.poll(() => savedPrompt(page)).toBe(merged)
  await page.reload()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(merged)
  const reopened = await openEditor(page)
  await expect(reopened.getByLabel('片段概要', { exact: true })).toHaveValue('五秒单镜头，推门后自然停顿再说话。')
  await reopened.getByRole('button', { name: '取消', exact: true }).click()
  expect(state.audioUploads).toEqual([])
})

test('cancel and Escape discard only the buffered edits and return focus to the entry', async ({ page }) => {
  await setup(page)
  const original = prompt()
  const editor = await openEditor(page, original)
  await editor.getByLabel('分镜与对白', { exact: true }).fill('这段缓冲修改不应写回。')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
  await expect(page.getByRole('button', { name: '按 H3 规范填写', exact: true })).toBeFocused()
  await page.getByRole('button', { name: '按 H3 规范填写', exact: true }).click()
  await expect(editor.getByLabel('分镜与对白', { exact: true })).toHaveValue(sections()[3])
  await editor.getByLabel('背景音乐', { exact: true }).fill('缓冲中的音乐。')
  await page.keyboard.press('Escape')
  await expect(editor).not.toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
})

test('whole-prompt import parses into six fields without changing the spoken text', async ({ page }) => {
  const state = await setup(page)
  const editor = await openEditor(page, '')
  await editor.getByRole('tab', { name: '全文导入', exact: true }).click()
  const imported = prompt()
  await editor.getByLabel('完整提示词', { exact: true }).fill(imported)
  await editor.getByRole('button', { name: '解析全文到六段', exact: true }).click()
  await editor.getByRole('tab', { name: '六段填写', exact: true }).click()
  for (const [index, label] of labels.entries()) await expect(editor.getByLabel(label, { exact: true })).toHaveValue(sections()[index])
  const merged = await preview(editor)
  expect(dialogue(merged)).toEqual([originalDialogue])
  expect(merged).toBe(imported)
  await editor.getByRole('button', { name: '应用六段提示词', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(imported)
  expect(state.imageUploads).toEqual([])
  expect(state.audioUploads).toEqual([])
})

test('native generated sound submits without any reference-audio upload or extra prompt API fields', async ({ page }) => {
  const state = await setup(page)
  const editor = await openEditor(page, prompt())
  await expect(editor).toContainText('不上传')
  const merged = await preview(editor)
  await editor.getByRole('button', { name: '应用六段提示词', exact: true }).click()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  expect(state.estimates).toHaveLength(1)
  expect(state.estimates[0]).toMatchObject({ prompt: merged, generateAudio: true, sourceMeta: { refs: [{ type: 'upload', id: 'local-preview-0' }] } })
  expect(state.audioUploads).toEqual([])
  expect(state.imageUploads).toEqual([])
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true }).getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(state.tasks).toHaveLength(1)
  expect(state.tasks[0]).toMatchObject({ prompt: merged, generateAudio: true, sourceMeta: { refs: [{ type: 'upload', id: 'upl_picture_1' }] } })
  expect(state.tasks[0]).not.toHaveProperty('subject_definitions')
  expect(state.tasks[0].sourceMeta).not.toHaveProperty('audios')
  expect(state.tasks[0].sourceMeta).not.toHaveProperty('audio')
  expect(state.audioUploads).toEqual([])
  expect(state.imageUploads).toEqual(['角色1.png'])
})

test('a global Picture 7 is mapped explicitly to the fifth file while Subject 7 and dialogue stay intact', async ({ page }) => {
  const state = await setup(page, 5)
  const original = prompt(7)
  const editor = await openEditor(page, original)
  await expect(editor.getByRole('button', { name: '应用六段提示词', exact: true })).toBeDisabled()
  await expect(editor).toContainText('没有对应图片')
  await editor.getByRole('tab', { name: '素材对应', exact: true }).click()
  await expect(editor).toContainText('环境.png')
  await editor.getByRole('combobox', { name: '将 Picture 7 对应到本次图片', exact: true }).click()
  await page.getByRole('option', { name: '<Picture 5> · 环境.png', exact: true }).click()
  await editor.getByRole('button', { name: '预览图片编号映射', exact: true }).click()
  const mapped = await editor.getByLabel('图片编号映射预览', { exact: true }).inputValue()
  expect(mapped).toContain('<Subject 7> 是 <Picture 5>')
  expect(dialogue(mapped)).toEqual(dialogue(original))
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
  await editor.getByRole('button', { name: '确认图片编号映射', exact: true }).click()
  await expect(editor.getByRole('button', { name: '应用六段提示词', exact: true })).toBeEnabled()
  await editor.getByRole('button', { name: '应用六段提示词', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(mapped)
  expect(state.estimates).toEqual([])
  expect(state.imageUploads).toEqual([])
  expect(state.audioUploads).toEqual([])
})

test('a pending swap of valid picture numbers must be confirmed or explicitly abandoned before applying', async ({ page }) => {
  const state = await setup(page, 2)
  const original = prompt(2)
  const editor = await openEditor(page, original)
  const apply = editor.getByRole('button', { name: '应用六段提示词', exact: true })
  await expect(apply).toBeEnabled()
  await editor.getByRole('tab', { name: '素材对应', exact: true }).click()
  const first = editor.getByRole('combobox', { name: '将 Picture 1 对应到本次图片', exact: true })
  const second = editor.getByRole('combobox', { name: '将 Picture 2 对应到本次图片', exact: true })
  const chooseSwap = async () => {
    await first.click()
    await page.getByRole('option', { name: '<Picture 2> · 角色2.png', exact: true }).click()
    await second.click()
    await page.getByRole('option', { name: '<Picture 1> · 角色1.png', exact: true }).click()
    await editor.getByRole('button', { name: '预览图片编号映射', exact: true }).click()
  }
  await chooseSwap()
  const mapped = await editor.getByLabel('图片编号映射预览', { exact: true }).inputValue()
  expect(mapped).toContain('<Subject 1> 是 <Picture 2>')
  expect(mapped).toContain('<Subject 7> 是 <Picture 1>')
  expect(dialogue(mapped)).toEqual(dialogue(original))
  await expect(apply).toBeDisabled()
  await editor.getByRole('tab', { name: '六段填写', exact: true }).click()
  const summary = editor.getByLabel('片段概要', { exact: true })
  await summary.fill((await summary.inputValue()) + ' 保持镜头顺序。')
  await expect(apply).toBeDisabled()
  await editor.getByRole('tab', { name: '素材对应', exact: true }).click()
  await expect(first).toHaveText('<Picture 2> · 角色2.png')
  await expect(second).toHaveText('<Picture 1> · 角色1.png')
  await expect(editor.getByLabel('图片编号映射预览', { exact: true })).not.toBeVisible()
  await editor.getByRole('button', { name: '预览图片编号映射', exact: true }).click()
  await expect(editor.getByLabel('图片编号映射预览', { exact: true })).toHaveValue(mapped.replace('summary:\n' + sections(2)[1], 'summary:\n' + sections(2)[1] + ' 保持镜头顺序。'))
  await expect(apply).toBeDisabled()
  await editor.getByRole('tab', { name: '六段填写', exact: true }).click()
  await summary.fill(sections(2)[1])
  await editor.getByRole('tab', { name: '素材对应', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
  await editor.getByRole('button', { name: '放弃图片编号映射', exact: true }).click()
  await expect(first).toHaveText('保留原编号')
  await expect(second).toHaveText('保留原编号')
  await expect(apply).toBeEnabled()
  expect(await preview(editor)).toBe(original)
  await editor.getByRole('tab', { name: '素材对应', exact: true }).click()
  await chooseSwap()
  await expect(apply).toBeDisabled()
  await editor.getByRole('button', { name: '确认图片编号映射', exact: true }).click()
  await expect(apply).toBeEnabled()
  await apply.click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(mapped)
  expect(state.estimates).toEqual([])
  expect(state.imageUploads).toEqual([])
  expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

test('an Audio 1 file reference without a file blocks application and is never silently deleted', async ({ page }) => {
  const state = await setup(page)
  const original = prompt(1, true)
  const editor = await openEditor(page, original)
  await expect(editor).toContainText('没有对应参考音频')
  await expect(editor.getByRole('button', { name: '应用六段提示词', exact: true })).toBeDisabled()
  await expect(editor.getByLabel('人物与素材定义', { exact: true })).toHaveValue(sections(1, true)[0])
  const merged = await preview(editor)
  expect(merged).toContain('<Audio 1>')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
  expect(state.estimates).toEqual([])
  expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

test('a plain prompt is preserved in the detailed field and cannot pretend to be a complete six-section prompt', async ({ page }) => {
  await setup(page)
  const original = `保留这一整段普通提示词，不要自动改对白。\n${originalDialogue}`
  const editor = await openEditor(page, original)
  await expect(editor.getByLabel('分镜与对白', { exact: true })).toHaveValue(original)
  await expect(editor.getByRole('button', { name: '应用六段提示词', exact: true })).toBeDisabled()
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
})

test('duplicate sections and text before the first section remain recoverable in full import', async ({ page }) => {
  const state = await setup(page)
  const editor = await openEditor(page, '')
  await editor.getByRole('tab', { name: '全文导入', exact: true }).click()
  const input = editor.getByLabel('完整提示词', { exact: true })
  for (const invalid of [`不要丢掉这行原文。\n${prompt()}`, `${prompt()}\n\nsummary:\n第二段概要不能被覆盖。`]) {
    await input.fill(invalid)
    await editor.getByRole('button', { name: '解析全文到六段', exact: true }).click()
    await expect(input).toHaveValue(invalid)
    await expect(editor.getByRole('button', { name: '应用六段提示词', exact: true })).toBeDisabled()
  }
  await input.fill(prompt())
  await editor.getByRole('button', { name: '解析全文到六段', exact: true }).click()
  await expect(editor.getByRole('button', { name: '应用六段提示词', exact: true })).toBeEnabled()
  await editor.getByRole('button', { name: '应用六段提示词', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(prompt())
  expect(state.tasks).toEqual([])
})

test('the combined prompt limit blocks applying oversized sections without truncating the buffered dialogue', async ({ page }) => {
  await setup(page)
  const original = prompt()
  const editor = await openEditor(page, original)
  const longBody = `${'场景细节。'.repeat(800)}\n${originalDialogue}`
  await editor.getByLabel('分镜与对白', { exact: true }).fill(longBody)
  await expect(editor.getByLabel('分镜与对白', { exact: true })).toHaveValue(longBody)
  await expect(editor.getByRole('button', { name: '应用六段提示词', exact: true })).toBeDisabled()
  await expect(editor).toContainText('4000')
  const merged = await preview(editor)
  expect(merged.length).toBeGreaterThan(4000)
  expect(dialogue(merged)).toEqual([originalDialogue])
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
})

test('visual H3 editor keeps the heading and apply action reachable on desktop and a short phone', async ({ page }, info) => {
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  const state = await setup(page, 5)
  const editor = await openEditor(page, prompt(5))
  await expect.poll(() => editor.evaluate(element => {
    const box = element.getBoundingClientRect()
    return box.top >= 8 && box.bottom <= window.innerHeight - 8 && box.left >= 8 && box.right <= window.innerWidth - 8
  })).toBe(true)
  const heading = editor.getByRole('heading', { name: 'H3 多图提示词规范', exact: true })
  const apply = editor.getByRole('button', { name: '应用六段提示词', exact: true })
  await editor.getByLabel('背景音乐', { exact: true }).scrollIntoViewIfNeeded()
  for (const control of [heading, apply]) {
    await expect(control).toBeVisible()
    const box = (await control.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(8)
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height - 8)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  const actual = info.outputPath('h3-prompt-editor-actual.png')
  const viewport = info.outputPath('h3-prompt-editor-viewport.png')
  await editor.screenshot({ path: actual, animations: 'disabled' })
  await page.screenshot({ path: viewport, animations: 'disabled' })
  await info.attach('h3-prompt-editor-actual', { path: actual, contentType: 'image/png' })
  await info.attach('h3-prompt-editor-viewport', { path: viewport, contentType: 'image/png' })
  await expect(editor).toHaveScreenshot('h3-prompt-editor.png', { animations: 'disabled' })
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  expect(state.imageUploads).toEqual([])
  expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([])
})

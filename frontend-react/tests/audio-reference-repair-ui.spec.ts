import { expect, test, type Locator, type Page } from '@playwright/test'
import type { RoleBindingDraft } from '../src/lib/role-bindings'
import { fixtureUser, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const picture = { name: 'ball.png', mimeType: 'image/png', buffer: png }
const names = ['voice-1.wav', 'voice-2.wav', 'voice-3.wav']
const dialogue = '<d>[Chinese] 警报！警报！检测到无牌飞剑、严重超载、违规逆行！</d>'
const dialogueLines = (text: string) => [...text.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0])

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

function promptWith(reference = '@已移除音频1') {
  return [
    'subject_definitions:',
    '<Subject 2> 是 <Picture 1> 中的青铜执法灵球，保留金色云纹与双侧铜鳍。',
    `${reference} is the voice-timbre reference for <Subject 2> (S2). Crisp, energetic mechanical-cute electronic voice.`,
    '', 'summary:',
    '[reference generation] + [audio reference] 十五秒，三镜硬切，灵球在最后一镜发出警报，无背景音乐。',
    '', 'retention_analysis:',
    '<Subject 2> (appears in [Shot 1], [Shot 2], [Shot 3]): fully_preserved - 保留青铜球身与金色云纹。',
    `${reference} ([Shot 3] 对白): fully_copy - <Subject 2> 警报播报音色与节奏完全跟随 ${reference}。`,
    '', 'detailed_description:',
    '[Shot 1] 00:00至00:05，远景，<Subject 2> 飞过明亮云海，无对白。',
    '[Shot 2] At 00:05.000, <scenetrans> 硬切。<Subject 2> 停在岗亭旁，无对白。',
    `[Shot 3] At 00:10.000, <scenetrans> 硬切。<Subject 2> (S2) 使用 ${reference} 的音色清脆播报：${dialogue}`,
    '', 'overall_soundscape:', '轻微高空风声、短促警报蜂鸣，不盖过对白。',
    '', 'non_diegetic_music:', 'N/A',
  ].join('\n')
}

type TestState = {
  estimates: Record<string, unknown>[]
  writes: string[]
}

async function setup(page: Page, audioCount = 0): Promise<TestState> {
  await mockApi(page)
  const state: TestState = { estimates: [], writes: [] }
  await page.route('**/api/v1/client/**', async route => {
    const request = route.request()
    const pathname = new URL(request.url()).pathname.replace('/api/v1', '')
    if (request.method() === 'GET' && pathname === '/client/projects/prj_1/roles') {
      return route.fulfill({ json: { projectId: 'prj_1', revision: 0, roles: [], updatedAt: '2026-11-23T01:00:00Z' } })
    }
    if (request.method() === 'POST' && pathname === '/client/tasks/estimate') {
      state.estimates.push(request.postDataJSON())
      return route.fulfill({ json: {
        available: true,
        selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } },
        billing: { estimatedTotal: .18, currency: 'CNY', pricePerSecond: .03 },
      } })
    }
    if (!['GET', 'HEAD'].includes(request.method())) {
      state.writes.push(`${request.method()} ${pathname}`)
      return route.fulfill({ status: 400, json: { message: '音频引用修复测试不允许上传或创建任务。' } })
    }
    return route.fallback()
  })
  await page.goto('/app/create')
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await page.getByLabel('添加参考图', { exact: true }).setInputFiles(picture)
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  const preferences = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
  const generated = preferences.getByRole('switch', { name: '自动生成音频', exact: true })
  await expect(generated).toHaveAttribute('aria-disabled', 'false')
  await generated.check()
  if (audioCount) await preferences.getByLabel('参考音频（可选）', { exact: true }).setInputFiles(names.slice(0, audioCount).map(voice))
  await preferences.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  return state
}

async function stored(page: Page) {
  return page.evaluate(userId => new Promise<{ names: string[]; prompt: string; generateAudio: boolean }>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(new Error('Could not read saved audio draft'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onerror = () => { db.close(); reject(new Error('Could not read saved audio draft')) }
      read.onsuccess = () => {
        const row = read.result as { draft?: { audios?: Array<{ name: string } | null>; prompt?: string; generateAudio?: boolean } } | undefined
        db.close()
        resolve({ names: row?.draft?.audios?.map(file => file?.name || '') || [], prompt: row?.draft?.prompt || '', generateAudio: !!row?.draft?.generateAudio })
      }
    }
  }), fixtureUser.id)
}

const repairOf = (page: Page) => page.getByRole('dialog', { name: '修复音频引用', exact: true })
const applyOf = (dialog: Locator) => dialog.getByRole('button', { name: '应用修复', exact: true })
const choiceOf = (dialog: Locator, removed = true) => dialog.getByRole('combobox', { name: new RegExp(`^${removed ? '已失效' : ''}音频\\s+1\\s*的修复方式$`) })

async function openRepair(page: Page) {
  await page.getByRole('button', { name: '修复音频引用', exact: true }).click()
  const dialog = repairOf(page)
  await expect(dialog).toBeVisible()
  await expect(applyOf(dialog)).toBeDisabled()
  return dialog
}

async function selectGenerated(page: Page, dialog: Locator, removed = true) {
  await choiceOf(dialog, removed).click()
  await page.getByRole('option', { name: '由模型生成声音', exact: true }).click()
}

async function storedRoleBindings(page: Page) {
  return page.evaluate(userId => new Promise<RoleBindingDraft | undefined>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(new Error('Could not read role bindings'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onerror = () => { db.close(); reject(new Error('Could not read role bindings')) }
      read.onsuccess = () => {
        const row = read.result as { draft?: { roleBindings?: RoleBindingDraft } } | undefined
        db.close(); resolve(row?.draft?.roleBindings)
      }
    }
  }), fixtureUser.id)
}

test('turning generated audio off and back on preserves prompt and all local audio files across refresh', async ({ page }) => {
  const state = await setup(page, 3)
  const prompt = '<Picture 1> speaks using <Audio 1>, <Audio 2> and <Audio 3>.'
  await page.getByLabel('画面描述', { exact: true }).fill(prompt)
  await expect.poll(() => stored(page)).toEqual({ names, prompt, generateAudio: true })
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  const preferences = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
  await preferences.getByRole('switch', { name: '自动生成音频', exact: true }).uncheck()
  await preferences.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(prompt)
  await expect.poll(() => stored(page)).toEqual({ names, prompt, generateAudio: false })
  await expect(page.getByRole('alert')).toContainText('自动生成音频已关闭')
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await page.reload()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(prompt)
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  await preferences.getByRole('switch', { name: '自动生成音频', exact: true }).check()
  await preferences.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  for (const number of [1, 2, 3]) await expect(page.getByRole('button', { name: `移除参考音频 ${number}`, exact: true })).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(prompt)
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  expect(state.estimates).toEqual([])
  expect(state.writes).toEqual([])
})

test('removed reference converts to generated voice only after preview and application, preserving dialogue', async ({ page }) => {
  const state = await setup(page)
  const prompt = promptWith()
  const inline = page.getByLabel('画面描述', { exact: true })
  await inline.fill(prompt)
  await expect.poll(() => stored(page)).toEqual({ names: [], prompt, generateAudio: true })
  let dialog = await openRepair(page)
  await expect(choiceOf(dialog)).toContainText('请选择修复方式')
  await selectGenerated(page, dialog)
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  const preview = await dialog.getByLabel('修复后的完整提示词', { exact: true }).inputValue()
  expect(preview).not.toMatch(/@已移除音频|<\s*Audio\b|audio reference|fully_copy/i)
  expect(preview).toContain('Crisp, energetic mechanical-cute electronic voice.')
  expect(preview).toContain('<Subject 2>')
  expect(preview).toContain('<Picture 1>')
  expect(preview).toContain('(S2)')
  expect(dialogueLines(preview)).toEqual([dialogue])
  await expect(applyOf(dialog)).toBeEnabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(inline).toHaveValue(prompt)
  await expect.poll(() => stored(page)).toEqual({ names: [], prompt, generateAudio: true })
  dialog = await openRepair(page)
  await expect(choiceOf(dialog)).toContainText('请选择修复方式')
  await selectGenerated(page, dialog)
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await applyOf(dialog).click()
  await expect(dialog).not.toBeVisible()
  await expect(inline).toHaveValue(preview)
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect.poll(() => state.estimates.length).toBe(1)
  expect(state.estimates[0]).toMatchObject({ prompt: preview, generateAudio: true })
  expect(state.estimates[0].sourceMeta).toEqual({ refs: [{ type: 'upload', id: 'local-preview-0' }] })
  expect(state.writes).toEqual([])
})

test('missing native audio reference can explicitly use model generated speech without uploading audio', async ({ page }) => {
  const state = await setup(page)
  const prompt = promptWith('<Audio 1>')
  await page.getByLabel('画面描述', { exact: true }).fill(prompt)
  const dialog = await openRepair(page)
  await selectGenerated(page, dialog, false)
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  const preview = await dialog.getByLabel('修复后的完整提示词', { exact: true }).inputValue()
  expect(preview).not.toMatch(/<\s*Audio\b|audio reference|fully_copy/i)
  expect(dialogueLines(preview)).toEqual([dialogue])
  await applyOf(dialog).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await expect.poll(async () => (await stored(page)).names).toEqual([])
  expect(state.estimates).toEqual([])
  expect(state.writes).toEqual([])
})

test('a removed reference never guesses a new attachment with the same number and needs explicit mapping', async ({ page }) => {
  const state = await setup(page, 1)
  const prompt = promptWith()
  await page.getByLabel('画面描述', { exact: true }).fill(prompt)
  const dialog = await openRepair(page)
  await expect(choiceOf(dialog)).toContainText('请选择修复方式')
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await expect(applyOf(dialog)).toBeDisabled()
  await choiceOf(dialog).click()
  await page.getByRole('option', { name: '<Audio 1> · voice-1.wav', exact: true }).click()
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  const preview = await dialog.getByLabel('修复后的完整提示词', { exact: true }).inputValue()
  expect(preview).not.toContain('@已移除音频1')
  expect(preview).toContain('<Audio 1>')
  expect(preview).toContain('audio reference')
  expect(dialogueLines(preview)).toEqual([dialogue])
  await selectGenerated(page, dialog)
  await expect(applyOf(dialog)).toBeDisabled()
  await choiceOf(dialog).click()
  await page.getByRole('option', { name: '<Audio 1> · voice-1.wav', exact: true }).click()
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await applyOf(dialog).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(preview)
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await expect.poll(async () => (await stored(page)).names).toEqual([names[0]])
  expect(state.estimates).toEqual([])
  expect(state.writes).toEqual([])
})

test('complex mixed soundtrack declarations stay unchanged and cannot apply an unsafe generated voice repair', async ({ page }) => {
  const state = await setup(page)
  const prompt = promptWith().replace(
    '@已移除音频1 is the voice-timbre reference for <Subject 2> (S2). Crisp, energetic mechanical-cute electronic voice.',
    '@已移除音频1 contains background music and the complete soundtrack for <Subject 2> (S2).',
  )
  const inline = page.getByLabel('画面描述', { exact: true })
  await inline.fill(prompt)
  const dialog = await openRepair(page)
  await selectGenerated(page, dialog)
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(applyOf(dialog)).toBeDisabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(inline).toHaveValue(prompt)
  expect(state.estimates).toEqual([])
  expect(state.writes).toEqual([])
})

test('turning off generated audio permits a silent prompt while retaining unused attachments outside the request', async ({ page }) => {
  const state = await setup(page, 3)
  const prompt = '<Picture 1> 中的灵球静静悬浮在云海上，不说话，生成无声视频。'
  await page.getByLabel('画面描述', { exact: true }).fill(prompt)
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  const preferences = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
  await preferences.getByRole('switch', { name: '自动生成音频', exact: true }).uncheck()
  await preferences.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await expect.poll(() => stored(page)).toEqual({ names, prompt, generateAudio: false })
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect.poll(() => state.estimates.length).toBe(1)
  expect(state.estimates[0]).toMatchObject({ prompt, generateAudio: false })
  expect(state.estimates[0].sourceMeta).toEqual({ refs: [{ type: 'upload', id: 'local-preview-0' }] })
  expect(state.writes).toEqual([])
})

test('a newer draft from another page blocks applying an older repair preview', async ({ page }) => {
  const state = await setup(page)
  const prompt = promptWith()
  const inline = page.getByLabel('画面描述', { exact: true })
  await inline.fill(prompt)
  await expect.poll(async () => (await stored(page)).prompt).toBe(prompt)
  const dialog = await openRepair(page)
  await selectGenerated(page, dialog)
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await expect(applyOf(dialog)).toBeEnabled()

  const peer = await page.context().newPage()
  const peerWrites: string[] = []
  await mockApi(peer)
  await peer.route('**/api/v1/client/**', route => {
    if (['GET', 'HEAD'].includes(route.request().method())) return route.fallback()
    peerWrites.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
    return route.fulfill({ status: 400, json: { message: '跨页草稿检查不允许业务写入。' } })
  })
  const updated = prompt + '\n新的场记：保留另一页面刚刚填写的内容。'
  try {
    await peer.goto('/app/create')
    await expect(peer.getByLabel('画面描述', { exact: true })).toHaveValue(prompt)
    await peer.getByLabel('画面描述', { exact: true }).fill(updated)
    await expect.poll(async () => (await stored(peer)).prompt).toBe(updated)
    await expect(applyOf(dialog)).toBeDisabled()
    await expect(dialog).toContainText('当前草稿或素材已变化')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(inline).toHaveValue(prompt)
    await expect.poll(async () => (await stored(page)).prompt).toBe(updated)
    expect(state.estimates).toEqual([])
    expect(state.writes).toEqual([])
    expect(peerWrites).toEqual([])
  } finally {
    await peer.close()
  }
})

test('repair preserves unsaved role profiles and requires fresh audio choices before role confirmation', async ({ page }) => {
  const state = await setup(page, 1)
  const roleName = '球球未保存资料'
  const description = '青铜云纹灵球，保留双侧铜鳍和镜头眼。'
  const voiceDescription = 'Crisp, energetic mechanical-cute electronic voice.'
  await page.getByLabel('画面描述', { exact: true }).fill(promptWith('<Audio 1>').replaceAll('(S2)', '(S1)'))
  const roleEntry = page.getByRole('button', { name: '设置角色与声音对应', exact: true })
  await roleEntry.click()
  const roleEditor = page.getByRole('dialog', { name: '角色与声音对应', exact: true })
  await expect(roleEditor.getByRole('button', { name: '新增角色', exact: true })).toBeEnabled()
  await roleEditor.getByRole('button', { name: '新增角色', exact: true }).click()
  await roleEditor.getByLabel('角色姓名', { exact: true }).fill(roleName)
  await roleEditor.getByLabel('人物外观与固定特征', { exact: true }).fill(description)
  await roleEditor.getByLabel('声线描述', { exact: true }).fill(voiceDescription)
  await roleEditor.getByLabel('本次 Subject 编号', { exact: true }).fill('2')
  await roleEditor.locator('.role-bindings-image-choice').filter({ hasText: '<Picture 1> ·' }).getByRole('checkbox').check()
  await roleEditor.getByRole('combobox', { name: '本次声音来源', exact: true }).click()
  await page.getByRole('option', { name: '<Audio 1> · voice-1.wav', exact: true }).click()
  await roleEditor.getByRole('tab', { name: '开口顺序', exact: true }).click()
  await roleEditor.getByRole('combobox', { name: `${roleName}的首次开口顺序`, exact: true }).click()
  await page.getByRole('option', { name: '第1个开口 · S1', exact: true }).click()
  await roleEditor.getByRole('button', { name: '预览对应提示词', exact: true }).click()
  await expect(roleEditor.getByRole('button', { name: '应用角色对应', exact: true })).toBeEnabled()
  await roleEditor.getByRole('button', { name: '应用角色对应', exact: true }).click()
  await expect.poll(async () => (await storedRoleBindings(page))?.roles[0]?.name).toBe(roleName)
  const before = (await storedRoleBindings(page))!
  expect(before.assignments[0].audioKey).toBeTruthy()
  await page.getByRole('button', { name: '移除参考音频 1', exact: true }).click()
  const repair = await openRepair(page)
  await selectGenerated(page, repair)
  await repair.getByRole('button', { name: '预览修复', exact: true }).click()
  await expect(applyOf(repair)).toBeEnabled()
  await applyOf(repair).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await expect.poll(async () => (await storedRoleBindings(page))?.appliedPrompt).toBe('')
  const after = (await storedRoleBindings(page))!
  expect(after.roles).toEqual(before.roles)
  expect(after.assignments.every(assignment => assignment.audioKey === undefined)).toBe(true)
  const stableIdentity = (value: RoleBindingDraft) => value.assignments.map(assignment => ({ roleId: assignment.roleId, subjectNumber: assignment.subjectNumber, imageKeys: assignment.imageKeys, speakerOrder: assignment.speakerOrder }))
  expect(stableIdentity(after)).toEqual(stableIdentity(before))

  await roleEntry.click()
  await expect(roleEditor.getByLabel('角色姓名', { exact: true })).toHaveValue(roleName)
  await expect(roleEditor.getByLabel('人物外观与固定特征', { exact: true })).toHaveValue(description)
  await expect(roleEditor.getByLabel('声线描述', { exact: true })).toHaveValue(voiceDescription)
  await expect(roleEditor.getByRole('combobox', { name: '本次声音来源', exact: true })).toContainText('不传参考音频')
  await roleEditor.getByRole('button', { name: '预览对应提示词', exact: true }).click()
  const confirmed = await roleEditor.getByLabel('角色对应后的完整提示词', { exact: true }).inputValue()
  expect(confirmed).not.toMatch(/@已移除音频|<\s*Audio\b/i)
  expect(dialogueLines(confirmed)).toEqual([dialogue])
  await expect(roleEditor.getByRole('button', { name: '应用角色对应', exact: true })).toBeEnabled()
  await roleEditor.getByRole('button', { name: '应用角色对应', exact: true }).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  expect(state.estimates).toEqual([])
  expect(state.writes).toEqual([])
})

test('unresolved valid audio prevents application even after a removed reference is explicitly mapped', async ({ page }) => {
  const state = await setup(page, 1)
  const prompt = '<Picture 1> 中的灵球使用 <Audio 1>，旧提示词还引用 @已移除音频1。'
  const inline = page.getByLabel('画面描述', { exact: true })
  await inline.fill(prompt)
  const dialog = await openRepair(page)
  await expect(choiceOf(dialog, false)).toContainText('保留当前引用')
  await choiceOf(dialog).click()
  await page.getByRole('option', { name: '<Audio 1> · voice-1.wav', exact: true }).click()
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await expect(applyOf(dialog)).toBeEnabled()
  await choiceOf(dialog, false).click()
  await page.getByRole('option', { name: '请选择修复方式', exact: true }).click()
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('请为每处音频引用选择明确的修复方式')
  await expect(applyOf(dialog)).toBeDisabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(inline).toHaveValue(prompt)
  expect(state.estimates).toEqual([])
  expect(state.writes).toEqual([])
})

test('visual review keeps repair choices, preview and confirmation reachable on desktop and a short phone', async ({ page }, info) => {
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  const state = await setup(page)
  await page.getByLabel('画面描述', { exact: true }).fill(promptWith())
  const dialog = await openRepair(page)
  await selectGenerated(page, dialog)
  await dialog.getByRole('button', { name: '预览修复', exact: true }).click()
  await expect(applyOf(dialog)).toBeEnabled()
  await expect.poll(() => dialog.evaluate(element => {
    const box = element.getBoundingClientRect()
    return box.top >= 8 && box.bottom <= window.innerHeight - 8 && box.left >= 8 && box.right <= window.innerWidth - 8
  })).toBe(true)
  for (const control of [dialog.getByRole('heading', { name: '修复音频引用', exact: true }), applyOf(dialog), dialog.getByRole('button', { name: '取消', exact: true })]) {
    await expect(control).toBeVisible()
    expect(await control.evaluate(element => {
      const box = element.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth
    })).toBe(true)
  }
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  const screenshot = info.outputPath('audio-reference-repair.png')
  await page.screenshot({ path: screenshot, animations: 'disabled' })
  await info.attach('audio-reference-repair', { path: screenshot, contentType: 'image/png' })
  await expect(page).toHaveScreenshot('audio-reference-repair.png', { animations: 'disabled' })
  await info.attach('audio-reference-repair-bounds', { body: JSON.stringify(await dialog.evaluate(element => {
    const box = element.getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight }
  })), contentType: 'application/json' })
  const preview = dialog.getByLabel('修复后的完整提示词', { exact: true })
  await preview.scrollIntoViewIfNeeded()
  await expect(preview).toBeInViewport({ ratio: .1 })
  await dialog.locator('.audio-reference-repair-body').evaluate(element => { element.scrollTop = element.scrollHeight })
  expect(await preview.evaluate(element => {
    const body = element.closest('.audio-reference-repair-body')!
    return element.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1
  })).toBe(true)
  await expect(applyOf(dialog)).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('heading', { name: '修复音频引用', exact: true })).toBeInViewport({ ratio: 1 })
  await preview.evaluate(element => { element.scrollTop = element.scrollHeight })
  const scrolledScreenshot = info.outputPath('audio-reference-repair-preview.png')
  await page.screenshot({ path: scrolledScreenshot, animations: 'disabled' })
  await info.attach('audio-reference-repair-preview', { path: scrolledScreenshot, contentType: 'image/png' })
  expect(state.estimates).toEqual([])
  expect(state.writes).toEqual([])
})

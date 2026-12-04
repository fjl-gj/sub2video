import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'
import type { RoleBindingDraft, RoleProfile } from '../src/lib/role-bindings'
import type { RoleUpload } from '../src/features/create/types'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const picture = (number: number, name = `picture-${number}.png`) => ({ name, mimeType: 'image/png', buffer: png })
const names = ['林峰', '刘猛', '柳如烟'] as const
const specs = [
  { name: '林峰', id: 'role_lin', subject: 1, picture: 1, order: 1, audio: 1 },
  { name: '刘猛', id: 'role_liu', subject: 4, picture: 4, order: 2, audio: 3 },
  { name: '柳如烟', id: 'role_yan', subject: 2, picture: 2, order: 3, audio: 2 },
] as const
const roleProfiles = (): RoleProfile[] => specs.map(item => ({ id: item.id, name: item.name, description: `${item.name}的外貌和服装保持一致。`, voiceDescription: `${item.name}的自然中文声线，吐字清楚。`, imageSources: [] }))
const lines = ['<d>[Chinese] 我会想办法。</d>', '<d>[Chinese] 柳嫂子，来送汤啊？</d>', '<d>[Chinese] 请你让开，别碰我。</d>']
const environment = '<Subject 7> 是 <Picture 5> 中的外卖站大院环境，保留院门和光照方向。'

function voice(number: number) {
  const buffer = Buffer.alloc(44 + 3200)
  buffer.write('RIFF', 0); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16000, 24); buffer.writeUInt32LE(32000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36); buffer.writeUInt32LE(3200, 40)
  return { name: `voice-${number}.wav`, mimeType: 'audio/wav', buffer }
}

function fullPrompt(audio = true) {
  const sections = {
    subject_definitions: [
      '<Subject 1> 是 <Picture 1> 中的林峰，黄黑骑手服，手拿红色单据。',
      '<Subject 2> 是 <Picture 2> 中的柳如烟，米白针织衫和粉色围裙。',
      '<Subject 3> 是 <Picture 3> 中的林果果，双丸子头，黄色背带裙。',
      '<Subject 4> 是 <Picture 4> 中的刘猛，寸头，金链和骑手背心。',
      environment,
      ...(audio ? ['<Audio 1> is the voice-timbre reference for <Subject 1> (S1).', '<Audio 2> is the voice-timbre reference for <Subject 2> (S2).', '<Audio 3> is the voice-timbre reference for <Subject 4> (S3).'] : []),
    ].join('\n'),
    summary: '[reference generation] 三镜短片，林峰发愁，刘猛拦路，柳如烟护住女儿。',
    retention_analysis: '<Subject 1>、<Subject 2>、<Subject 3>、<Subject 4> 的外貌和服装保持一致，<Subject 7> 保留院门与光照。',
    detailed_description: `[Shot 1] 固定近景，<Subject 1> (S1) 低声说：${lines[0]}\n[Shot 2] 硬切中景，<Subject 4> (S3) 拦路说：${lines[1]}\n[Shot 3] 硬切近景，<Subject 2> (S2) 护住女儿说：${lines[2]}`,
    overall_soundscape: '盛夏蝉鸣与轻微院落底噪，声音不盖过对白。',
    non_diegetic_music: 'N/A',
  }
  return Object.entries(sections).map(([key, value]) => `${key}:\n${value}`).join('\n\n')
}

const dialogues = (text: string) => [...text.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0])
const editorOf = (page: Page) => page.getByRole('dialog', { name: '角色与声音对应', exact: true })
const entryOf = (page: Page) => page.getByRole('button', { name: '设置角色与声音对应', exact: true })
const applyOf = (editor: Locator) => editor.getByRole('button', { name: '应用角色对应', exact: true })

async function setup(page: Page, options: { audios?: number; generatedAudio?: boolean; profiles?: RoleProfile[] } = {}) {
  await mockApi(page)
  const state = {
    revision: 0,
    roles: structuredClone(options.profiles || roleProfiles()),
    roleReads: 0,
    roleWrites: [] as { expectedRevision: number; roles: RoleProfile[] }[],
    nextSave: 'success' as 'success' | 'conflict' | 'unknown',
    imageUploads: [] as string[],
    audioUploads: [] as string[],
    estimates: [] as Record<string, unknown>[],
    tasks: [] as Record<string, unknown>[],
    unexpectedWrites: [] as string[],
  }
  await page.route('**/api/v1/client/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    if (path === '/client/projects/prj_1/roles') {
      if (request.method() === 'GET') {
        state.roleReads++
        return route.fulfill({ json: { projectId: 'prj_1', revision: state.revision, roles: state.roles, updatedAt: '2026-11-17T01:00:00Z' } })
      }
      expect(request.method()).toBe('PUT')
      const value = request.postDataJSON() as { expectedRevision: number; roles: RoleProfile[] }
      state.roleWrites.push(structuredClone(value))
      if (state.nextSave === 'conflict') {
        state.revision++
        state.nextSave = 'success'
        return route.fulfill({ status: 409, json: { code: 'PROJECT_ROLES_CONFLICT', message: '角色资料已被其他页面更新，请重新读取。' } })
      }
      expect(value.expectedRevision).toBe(state.revision)
      state.roles = structuredClone(value.roles); state.revision++
      if (state.nextSave === 'unknown') {
        state.nextSave = 'success'
        return route.fulfill({ status: 503, json: { message: '保存结果暂未确认。' } })
      }
      return route.fulfill({ json: { projectId: 'prj_1', revision: state.revision, roles: state.roles, updatedAt: '2026-11-17T01:01:00Z' } })
    }
    if (path === '/client/uploads' && request.method() === 'POST' || path === '/client/uploads/reference-audio') {
      const name = /filename="([^"]+)"/.exec(request.postDataBuffer()?.toString() || '')?.[1] || ''
      const audio = path.endsWith('reference-audio')
      const number = Number(/-(\d+)\./.exec(name)?.[1] || 0)
      expect(number).toBeGreaterThan(0)
      ;(audio ? state.audioUploads : state.imageUploads).push(name)
      return route.fulfill({ status: 201, json: { id: `upl_${audio ? 'voice' : 'picture'}_${number}`, fileName: name } })
    }
    if (/^\/client\/uploads\/upl_(?:voice|picture)_\d+$/.test(path) && request.method() === 'GET') {
      return route.fulfill({ body: path.includes('voice') ? voice(1).buffer : png, contentType: path.includes('voice') ? 'audio/wav' : 'image/png' })
    }
    if (path === '/client/tasks/estimate') {
      state.estimates.push(request.postDataJSON())
      return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } }, billing: { estimatedTotal: .18, currency: 'CNY', pricePerSecond: .03 } } })
    }
    if (path === '/client/tasks' && request.method() === 'POST') {
      state.tasks.push(request.postDataJSON())
      return route.fulfill({ status: 201, json: { task: { id: 'tsk_1' } } })
    }
    if (!['GET', 'HEAD'].includes(request.method())) {
      state.unexpectedWrites.push(`${request.method()} ${path}`)
      return route.fulfill({ status: 400, json: { message: '角色对应验收不允许其他业务写请求。' } })
    }
    return route.fallback()
  })
  await page.goto('/app/create')
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles(Array.from({ length: 5 }, (_, index) => picture(index + 1)))
  await expect(entryOf(page)).toBeEnabled()
  if (options.generatedAudio !== false) {
    await page.getByRole('button', { name: '创作偏好', exact: true }).click()
    const preferences = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
    await preferences.getByRole('switch', { name: '自动生成音频', exact: true }).check()
    if ((options.audios ?? 3) > 0) await preferences.getByLabel('参考音频（可选）', { exact: true }).setInputFiles(Array.from({ length: options.audios ?? 3 }, (_, index) => voice(index + 1)))
    await preferences.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  }
  await page.getByLabel('画面描述', { exact: true }).fill(fullPrompt((options.audios ?? 3) > 0 && options.generatedAudio !== false))
  await expect(entryOf(page)).toBeEnabled()
  return state
}

async function openEditor(page: Page) {
  await entryOf(page).click()
  const editor = editorOf(page)
  await expect(editor).toBeVisible()
  await expect(editor.getByRole('button', { name: '新增角色', exact: true })).toBeEnabled()
  return editor
}

async function selectRole(editor: Locator, name: string) {
  await editor.getByRole('tab', { name: '角色与素材', exact: true }).click()
  await editor.getByRole('navigation', { name: '项目角色列表', exact: true }).getByRole('button').filter({ hasText: name }).click()
  await expect(editor.getByLabel('角色姓名', { exact: true })).toHaveValue(name)
}

async function configure(page: Page, editor: Locator, audio = true) {
  for (const spec of specs) {
    await selectRole(editor, spec.name)
    await editor.getByRole('checkbox', { name: '本次使用此角色', exact: true }).check()
    await editor.getByLabel('本次 Subject 编号', { exact: true }).fill(String(spec.subject))
    await editor.locator('.role-bindings-image-choice').filter({ hasText: `<Picture ${spec.picture}> ·` }).getByRole('checkbox').check()
    if (audio) {
      await editor.getByRole('combobox', { name: '本次声音来源', exact: true }).click()
      await page.getByRole('option', { name: `<Audio ${spec.audio}> · voice-${spec.audio}.wav`, exact: true }).click()
    }
  }
  await editor.getByRole('tab', { name: '开口顺序', exact: true }).click()
  for (const spec of specs) {
    await editor.getByRole('combobox', { name: `${spec.name}的首次开口顺序`, exact: true }).click()
    await page.getByRole('option', { name: `第${spec.order}个开口 · S${spec.order}`, exact: true }).click()
  }
}

async function preview(editor: Locator) {
  await editor.getByRole('button', { name: '预览对应提示词', exact: true }).click()
  return editor.getByLabel('角色对应后的完整提示词', { exact: true }).inputValue()
}

async function stored(page: Page) {
  return page.evaluate(userId => new Promise<{ prompt: string; roleBindings?: RoleBindingDraft; roleUploads?: RoleUpload[]; images: Array<{ name: string; type?: string; id?: string } | null>; audios: Array<{ name: string; type?: string; id?: string } | null> }>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(new Error('Could not read the draft'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onerror = () => { db.close(); reject(new Error('Could not read the draft')) }
      read.onsuccess = () => {
        const value = read.result as { draft: { prompt: string; roleBindings?: RoleBindingDraft; roleUploads?: RoleUpload[]; images: Array<File | { name: string; type: string; id: string } | null>; audios: Array<File | { name: string; type: string; id: string } | null> } }
        const describe = (files: typeof value.draft.images) => files.map(file => !file ? null : file instanceof File ? { name: file.name } : { name: file.name, type: file.type, id: file.id })
        db.close(); resolve({ prompt: value.draft.prompt, roleBindings: value.draft.roleBindings, roleUploads: value.draft.roleUploads, images: describe(value.draft.images), audios: describe(value.draft.audios) })
      }
    }
  }), fixtureUser.id)
}

test('three role bindings preserve dialogue and attachment order through explicit project save, apply and task submission', async ({ page }) => {
  const state = await setup(page)
  const original = fullPrompt()
  const editor = await openEditor(page)
  await configure(page, editor)
  const mapped = await preview(editor)
  await expect(applyOf(editor)).toBeEnabled()
  expect(mapped).toContain(environment)
  expect(dialogues(mapped)).toEqual(lines)
  expect(mapped).toContain('<Subject 4> (S2) 拦路说：')
  expect(mapped).toContain('<Subject 2> (S3) 护住女儿说：')
  expect(mapped).toContain('<Audio 3> is the voice-timbre reference for <Subject 4> (S2).')
  expect(mapped).toContain('<Audio 2> is the voice-timbre reference for <Subject 2> (S3).')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
  expect(state.imageUploads).toEqual([]); expect(state.audioUploads).toEqual([]); expect(state.roleWrites).toEqual([])
  await editor.getByRole('tab', { name: '角色与素材', exact: true }).click()
  await editor.getByRole('button', { name: '保存项目角色', exact: true }).click()
  await expect.poll(() => state.roleWrites.length).toBe(1)
  await expect(editor.getByText('项目角色已保存。取消或关闭本窗口不会撤销这次明确保存。', { exact: true })).toBeVisible()
  expect(state.roles.map(role => ({ name: role.name, images: role.imageSources, audio: role.audioSource }))).toEqual([
    { name: '林峰', images: [{ type: 'upload', id: 'upl_picture_1' }], audio: { type: 'upload', id: 'upl_voice_1' } },
    { name: '刘猛', images: [{ type: 'upload', id: 'upl_picture_4' }], audio: { type: 'upload', id: 'upl_voice_3' } },
    { name: '柳如烟', images: [{ type: 'upload', id: 'upl_picture_2' }], audio: { type: 'upload', id: 'upl_voice_2' } },
  ])
  const imageUploadsAfterSave = [...state.imageUploads]
  const audioUploadsAfterSave = [...state.audioUploads]
  expect(imageUploadsAfterSave).toEqual(['picture-1.png', 'picture-4.png', 'picture-2.png'])
  expect(audioUploadsAfterSave).toEqual(['voice-1.wav', 'voice-3.wav', 'voice-2.wav'])
  await expect(applyOf(editor)).toBeDisabled()
  const savedMapped = await preview(editor)
  expect(savedMapped).toBe(mapped)
  await applyOf(editor).click()
  await expect(editor).not.toBeVisible()
  await expect.poll(async () => (await stored(page)).prompt).toBe(mapped)
  const applied = await stored(page)
  expect(applied.images.map(file => file?.name)).toEqual([1, 2, 3, 4, 5].map(number => `picture-${number}.png`))
  expect(applied.audios.map(file => file?.name)).toEqual([1, 2, 3].map(number => `voice-${number}.wav`))
  expect(applied.roleBindings?.assignments.map(item => ({ subject: item.subjectNumber, audio: item.audioKey, order: item.speakerOrder }))).toEqual([
    { subject: 1, audio: 'upload:upl_voice_1', order: 1 }, { subject: 4, audio: 'upload:upl_voice_3', order: 2 }, { subject: 2, audio: 'upload:upl_voice_2', order: 3 },
  ])
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  expect(state.estimates.at(-1)).toMatchObject({ prompt: mapped, generateAudio: true, sourceMeta: { audios: [1, 2, 3].map(number => ({ type: 'upload', id: `upl_voice_${number}` })) } })
  expect(state.imageUploads).toEqual(imageUploadsAfterSave); expect(state.audioUploads).toEqual(audioUploadsAfterSave)
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true }).getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(state.tasks).toHaveLength(1)
  expect(state.tasks[0]).toMatchObject({ prompt: mapped, generateAudio: true, sourceMeta: { refs: [1, 2, 3, 4, 5].map(number => ({ type: 'upload', id: `upl_picture_${number}` })), audios: [1, 2, 3].map(number => ({ type: 'upload', id: `upl_voice_${number}` })) } })
  expect(state.imageUploads).toEqual([...imageUploadsAfterSave, 'picture-3.png', 'picture-5.png'])
  expect(state.audioUploads).toEqual(audioUploadsAfterSave)
  expect(state.unexpectedWrites).toEqual([])
})

test('cancel and Escape discard buffered role edits without uploading or changing the prompt', async ({ page }) => {
  const state = await setup(page)
  for (const close of ['cancel', 'escape'] as const) {
    const editor = await openEditor(page)
    await editor.getByLabel('角色姓名', { exact: true }).fill('仅在缓冲区的新名字')
    if (close === 'cancel') await editor.getByRole('button', { name: '取消', exact: true }).click()
    else await page.keyboard.press('Escape')
    await expect(editor).not.toBeVisible()
    await expect(entryOf(page)).toBeFocused()
    await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(fullPrompt())
  }
  expect(state.roles.map(role => role.name)).toEqual(names)
  expect(state.imageUploads).toEqual([]); expect(state.audioUploads).toEqual([]); expect(state.roleWrites).toEqual([]); expect(state.tasks).toEqual([])
})

test('native generated voices require no Audio file labels or uploads and applied mappings survive refresh', async ({ page }) => {
  const state = await setup(page, { audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  const mapped = await preview(editor)
  await expect(applyOf(editor)).toBeEnabled()
  expect(mapped).not.toMatch(/<Audio\s+\d+>/)
  for (const name of names) expect(mapped).toContain(`${name}的自然中文声线`)
  await applyOf(editor).click()
  await expect.poll(async () => (await stored(page)).roleBindings?.assignments.length).toBe(3)
  await page.reload()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(mapped)
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  const reopened = await openEditor(page)
  await reopened.getByRole('tab', { name: '开口顺序', exact: true }).click()
  await expect(reopened.getByRole('combobox', { name: '刘猛的首次开口顺序', exact: true })).toContainText('S2')
  await reopened.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  expect(state.estimates.at(-1)).toMatchObject({ prompt: mapped, generateAudio: true, sourceMeta: { refs: expect.any(Array) } })
  expect((state.estimates.at(-1)?.sourceMeta as Record<string, unknown>).audios).toBeUndefined()
  expect(state.imageUploads).toEqual([]); expect(state.audioUploads).toEqual([]); expect(state.roleWrites).toEqual([])
})

test('a shared image can represent two subjects while a silent child keeps no speaker or voice file number', async ({ page }) => {
  const child: RoleProfile = { id: 'role_child', name: '林果果', description: '双丸子头和黄色背带裙。', voiceDescription: '', imageSources: [] }
  await setup(page, { audios: 0, profiles: [...roleProfiles(), child] })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await selectRole(editor, child.name)
  await editor.getByRole('checkbox', { name: '本次使用此角色', exact: true }).check()
  await editor.getByLabel('本次 Subject 编号', { exact: true }).fill('3')
  await editor.locator('.role-bindings-image-choice').filter({ hasText: '<Picture 2> ·' }).getByRole('checkbox').check()
  const mapped = await preview(editor)
  await expect(applyOf(editor)).toBeEnabled()
  expect(mapped).toContain('<Subject 3> 是 <Picture 2> 中的林果果')
  expect(mapped).toContain('角色对应 <Subject 3>：林果果')
  expect(mapped).toContain('本次不说话')
  expect(mapped).not.toMatch(/<Subject 3>\s*\(S\d+\)/)
  expect(dialogues(mapped)).toEqual(lines)
})

for (const change of ['replace', 'remove'] as const) test(`a bound image ${change} invalidates the stable role identity until the user repairs or clears the binding`, async ({ page }) => {
  await setup(page, { audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await preview(editor)
  await applyOf(editor).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  if (change === 'replace') await page.getByLabel('参考图 1', { exact: true }).setInputFiles(picture(9))
  else {
    await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
    const imageDialog = page.getByRole('dialog', { name: '图片预览', exact: true })
    await imageDialog.getByRole('button', { name: '查看参考图 1', exact: true }).click()
    await imageDialog.getByRole('button', { name: '移除参考图 1', exact: true }).click()
    await page.keyboard.press('Escape')
  }
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await expect(page.getByText(/绑定的图片已移除或替换/)).toBeVisible()
  const reopened = await openEditor(page)
  await reopened.getByRole('button', { name: '预览对应提示词', exact: true }).click()
  await expect(applyOf(reopened)).toBeDisabled()
  await reopened.getByRole('button', { name: '解除本次角色对应', exact: true }).click()
  await expect(reopened).not.toBeVisible()
  if (change === 'replace') await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  // On removal the original prompt's explicit invalidated Picture still needs
  // repair independently; clearing role metadata must not silently erase it.
  else await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
})

for (const change of ['replace', 'remove'] as const) test(`a bound audio ${change} cannot silently attach a character to the next audio slot`, async ({ page }) => {
  await setup(page)
  const editor = await openEditor(page)
  await configure(page, editor)
  await preview(editor)
  await applyOf(editor).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeEnabled()
  await expect.poll(async () => (await stored(page)).roleBindings?.assignments.length).toBe(3)
  const previousKey = (await stored(page)).roleBindings!.assignments.find(item => item.roleId === 'role_lin')!.audioKey
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  const preferences = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
  if (change === 'replace') await preferences.getByLabel('替换参考音频 1', { exact: true }).setInputFiles(voice(9))
  else await preferences.getByRole('button', { name: '移除已选音频 1', exact: true }).click()
  await preferences.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await expect(page.getByText(/绑定的音频已移除或替换/)).toBeVisible()
  const current = await stored(page)
  expect(current.roleBindings?.assignments.find(item => item.roleId === 'role_lin')?.audioKey).toBe(previousKey)
  const reopened = await openEditor(page)
  await preview(reopened)
  await expect(applyOf(reopened)).toBeDisabled()
})

test('project roles persist only on explicit save and can be loaded again after refresh', async ({ page }) => {
  const state = await setup(page, { audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await editor.getByRole('tab', { name: '角色与素材', exact: true }).click()
  await selectRole(editor, '林峰')
  await editor.getByLabel('声线描述', { exact: true }).fill('保存到项目的低沉青年男声。')
  await editor.getByRole('button', { name: '保存项目角色', exact: true }).click()
  await expect.poll(() => state.roleWrites.length).toBe(1)
  await expect(editor.getByText(/项目角色已保存。/)).toBeVisible()
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await page.reload()
  const reopened = await openEditor(page)
  await expect(reopened.getByLabel('声线描述', { exact: true })).toHaveValue('保存到项目的低沉青年男声。')
  expect(state.roleReads).toBeGreaterThanOrEqual(2)
  expect(state.roleWrites).toHaveLength(1)
  expect(state.tasks).toEqual([])
  expect(state.roles[0].imageSources).toEqual([{ type: 'upload', id: 'upl_picture_1' }])
})

test('unsaved voice edits used by this draft survive reopen at the same project revision', async ({ page }) => {
  const state = await setup(page, { audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await selectRole(editor, '林峰')
  const localVoice = '仅本次草稿采用的沉稳男声，后半句轻声。'
  await editor.getByLabel('声线描述', { exact: true }).fill(localVoice)
  const mapped = await preview(editor)
  expect(mapped).toContain(localVoice)
  await applyOf(editor).click()
  await expect.poll(async () => (await stored(page)).prompt).toBe(mapped)
  await page.reload()
  const reopened = await openEditor(page)
  await expect(reopened.getByLabel('声线描述', { exact: true })).toHaveValue(localVoice)
  expect(state.roleWrites).toEqual([])
  expect(state.roles[0].voiceDescription).not.toBe(localVoice)
  await reopened.getByRole('button', { name: '取消', exact: true }).click()
  state.revision++
  state.roles[0].voiceDescription = '另一页面保存的新声线。'
  const updated = await openEditor(page)
  await expect(updated.getByLabel('声线描述', { exact: true })).toHaveValue('另一页面保存的新声线。')
  await expect(updated.getByText(/项目角色已有更新，已读取最新项目资料/)).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(mapped)
})

for (const failure of ['conflict', 'unknown'] as const) test(`a ${failure} project save requires rereading and never retries the write automatically`, async ({ page }) => {
  const state = await setup(page, { audios: 0 })
  state.nextSave = failure
  const editor = await openEditor(page)
  await editor.getByLabel('声线描述', { exact: true }).fill('这次明确保存的声线。')
  await editor.getByRole('button', { name: '保存项目角色', exact: true }).click()
  await expect.poll(() => state.roleWrites.length).toBe(1)
  await expect(editor.getByRole('button', { name: '保存项目角色', exact: true })).toBeDisabled()
  await expect(editor.getByText(/不会自动重试保存/)).toBeVisible()
  await editor.getByRole('button', { name: '重新读取当前资料', exact: true }).click()
  await expect(editor.getByRole('button', { name: '保存项目角色', exact: true })).toBeEnabled()
  expect(state.roleReads).toBeGreaterThanOrEqual(2)
  expect(state.roleWrites).toHaveLength(1)
  if (failure === 'unknown') await expect(editor.getByLabel('声线描述', { exact: true })).toHaveValue('这次明确保存的声线。')
  expect(state.imageUploads).toEqual([]); expect(state.audioUploads).toEqual([]); expect(state.tasks).toEqual([])
})

test('a draft changed by another tab blocks an old role preview from applying', async ({ page }) => {
  await setup(page, { audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await preview(editor)
  await expect(applyOf(editor)).toBeEnabled()
  await page.evaluate(userId => window.dispatchEvent(new StorageEvent('storage', { key: `s2v.react-draft-revision.${userId}`, newValue: 'other-tab-revision' })), fixtureUser.id)
  await expect(applyOf(editor)).toBeDisabled()
  await expect(editor.getByText('当前草稿或素材已变化', { exact: true })).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(fullPrompt(false))
})

test('speaking roles cannot apply when automatic audio generation is disabled', async ({ page }) => {
  await setup(page, { generatedAudio: false, audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await preview(editor)
  await expect(applyOf(editor)).toBeDisabled()
  await expect(editor.getByText(/开启自动生成音频/).first()).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(fullPrompt(false))
})

test('merged role descriptions over 4000 characters remain previewable but cannot replace the prompt', async ({ page }) => {
  const profiles = roleProfiles().map(role => ({ ...role, description: '保留人物的面部和服装。'.repeat(90).slice(0, 1000), voiceDescription: '自然中文对白。'.repeat(70).slice(0, 500) }))
  await setup(page, { audios: 0, profiles })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  const text = await preview(editor)
  expect(text.length).toBeGreaterThan(4000)
  await expect(applyOf(editor)).toBeDisabled()
  await expect(editor.getByText(/4000/)).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(fullPrompt(false))
})

test('visual role mapping uses readable thumbnails and fixed accessible actions on desktop and phones', async ({ page }) => {
  const state = await setup(page)
  const editor = await openEditor(page)
  await configure(page, editor)
  await preview(editor)
  await selectRole(editor, '林峰')
  await page.evaluate(() => document.fonts.ready)
  const thumbnails = editor.locator('.role-bindings-thumb img')
  await expect(thumbnails).toHaveCount(5)
  await expect.poll(() => thumbnails.evaluateAll(elements => elements.every(element => (element as HTMLImageElement).naturalWidth > 0))).toBe(true)
  await expect(editor.getByRole('button', { name: '预览对应提示词', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(applyOf(editor)).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth)).toBe(0)
  await page.screenshot({ path: test.info().outputPath('role-bindings-editor-review.png'), animations: 'disabled' })
  await expect(page).toHaveScreenshot('role-bindings-editor.png', { animations: 'disabled' })
  expect(state.imageUploads).toEqual([]); expect(state.audioUploads).toEqual([]); expect(state.tasks).toEqual([])
})

test('a 320 by 568 role editor keeps all tabs and explicit actions within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await setup(page, { audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await preview(editor)
  const footer = editor.locator('.role-bindings-footer')
  for (const button of await footer.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 })
  for (const tab of ['角色与素材', '开口顺序', '提示词预览']) await expect(editor.getByRole('tab', { name: tab, exact: true })).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth)).toBe(0)
  await page.screenshot({ path: test.info().outputPath('role-bindings-editor-short-review.png'), animations: 'disabled' })
})

test('editing an enabled saved role without selecting current files preserves its existing image and audio sources', async ({ page }) => {
  const profiles: RoleProfile[] = roleProfiles().map((role, index) => ({
    ...role,
    imageSources: [{ type: 'upload', id: `upl_picture_${specs[index].picture}` }],
    audioSource: { type: 'upload', id: `upl_voice_${specs[index].audio}` },
  }))
  const state = await setup(page, { audios: 0, profiles })
  const original = structuredClone(state.roles)
  const editor = await openEditor(page)
  await editor.getByRole('checkbox', { name: '本次使用此角色', exact: true }).check()
  await expect(editor.locator('.role-bindings-image-choice').getByRole('checkbox', { checked: true })).toHaveCount(0)
  await editor.getByLabel('角色姓名', { exact: true }).fill('林峰（资料更新）')
  await editor.getByLabel('声线描述', { exact: true }).fill('新的项目声线描述，仍沿用已保存的声音参考。')
  await editor.getByRole('button', { name: '保存项目角色', exact: true }).click()
  await expect.poll(() => state.roleWrites.length).toBe(1)
  await expect(editor.getByText(/项目角色已保存。/)).toBeVisible()
  expect(state.roleWrites[0].expectedRevision).toBe(0)
  expect(state.roles[0]).toMatchObject({ name: '林峰（资料更新）', voiceDescription: '新的项目声线描述，仍沿用已保存的声音参考。', imageSources: original[0].imageSources, audioSource: original[0].audioSource })
  expect(state.roles.slice(1)).toEqual(original.slice(1))
  expect(state.imageUploads).toEqual([]); expect(state.audioUploads).toEqual([])
  expect(state.tasks).toEqual([]); expect(state.unexpectedWrites).toEqual([])
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(fullPrompt(false))
})

test('a role removed by a newer project revision is not resurrected from an older local binding snapshot', async ({ page }) => {
  const state = await setup(page, { audios: 0 })
  const editor = await openEditor(page)
  await configure(page, editor, false)
  await preview(editor)
  await applyOf(editor).click()
  await expect.poll(async () => (await stored(page)).roleBindings?.roles.length).toBe(3)
  const applied = (await stored(page)).prompt
  state.roles = state.roles.filter(role => role.id !== 'role_lin')
  state.revision++
  const reopened = await openEditor(page)
  const navigation = reopened.getByRole('navigation', { name: '项目角色列表', exact: true })
  await expect(navigation.getByRole('button').filter({ hasText: '林峰' })).toHaveCount(0)
  await expect(navigation.getByRole('button')).toHaveCount(2)
  await expect(reopened.getByText(/项目角色已有更新，已读取最新项目资料/)).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(applied)
  expect(state.roleWrites).toEqual([])
  expect(state.roles.map(role => role.name)).toEqual(['刘猛', '柳如烟'])
})

test('saved upload identities survive cancel and refresh and are reused by direct generation without applying role text', async ({ page }) => {
  const state = await setup(page)
  const original = fullPrompt()
  const editor = await openEditor(page)
  await configure(page, editor)
  await editor.getByRole('tab', { name: '角色与素材', exact: true }).click()
  await editor.getByRole('button', { name: '保存项目角色', exact: true }).click()
  await expect.poll(() => state.roleWrites.length).toBe(1)
  await expect(editor.getByText(/项目角色已保存。/)).toBeVisible()
  await expect.poll(async () => (await stored(page)).roleUploads?.length).toBe(6)
  const savedImageUploads = [...state.imageUploads]
  const savedAudioUploads = [...state.audioUploads]
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  expect((await stored(page)).roleBindings).toBeUndefined()
  await page.reload()
  await expect(entryOf(page)).toBeEnabled()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original)
  const recovered = await stored(page)
  expect(recovered.roleUploads).toHaveLength(6)
  expect(recovered.images.map(file => file?.name)).toEqual([1, 2, 3, 4, 5].map(number => `picture-${number}.png`))
  expect(recovered.audios.map(file => file?.name)).toEqual([1, 2, 3].map(number => `voice-${number}.wav`))
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  expect(state.imageUploads).toEqual(savedImageUploads); expect(state.audioUploads).toEqual(savedAudioUploads)
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('dialog', { name: '确认生成这个镜头？', exact: true }).getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_1$/)
  expect(state.tasks).toHaveLength(1)
  expect(state.tasks[0]).toMatchObject({ prompt: original, generateAudio: true, sourceMeta: { refs: [1, 2, 3, 4, 5].map(number => ({ type: 'upload', id: `upl_picture_${number}` })), audios: [1, 2, 3].map(number => ({ type: 'upload', id: `upl_voice_${number}` })) } })
  expect(state.imageUploads).toEqual([...savedImageUploads, 'picture-3.png', 'picture-5.png'])
  expect(state.audioUploads).toEqual(savedAudioUploads)
  expect(state.roleWrites).toHaveLength(1); expect(state.unexpectedWrites).toEqual([])
})

test('reopening and loading saved role sources reuses the known local files instead of appending duplicate uploads', async ({ page }) => {
  const state = await setup(page)
  const editor = await openEditor(page)
  await configure(page, editor)
  await editor.getByRole('tab', { name: '角色与素材', exact: true }).click()
  await editor.getByRole('button', { name: '保存项目角色', exact: true }).click()
  await expect.poll(() => state.roleWrites.length).toBe(1)
  await expect(editor.getByText(/项目角色已保存。/)).toBeVisible()
  await expect.poll(async () => (await stored(page)).roleUploads?.length).toBe(6)
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  const before = await stored(page)
  const reopened = await openEditor(page)
  for (const spec of specs) {
    await selectRole(reopened, spec.name)
    await reopened.getByRole('checkbox', { name: '本次使用此角色', exact: true }).check()
  }
  await reopened.getByRole('button', { name: '使用已存角色素材', exact: true }).click()
  await expect(reopened).not.toBeVisible()
  await expect.poll(async () => (await stored(page)).images.length).toBe(5)
  await expect.poll(async () => (await stored(page)).audios.length).toBe(3)
  const after = await stored(page)
  expect(after.images).toEqual(before.images)
  expect(after.audios).toEqual(before.audios)
  expect(after.prompt).toBe(before.prompt)
  expect(state.imageUploads).toEqual(['picture-1.png', 'picture-4.png', 'picture-2.png'])
  expect(state.audioUploads).toEqual(['voice-1.wav', 'voice-3.wav', 'voice-2.wav'])
  expect(state.roleWrites).toHaveLength(1); expect(state.tasks).toEqual([])
})

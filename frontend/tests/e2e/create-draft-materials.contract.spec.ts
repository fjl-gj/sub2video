import { expect, test, type Page } from '@playwright/test'

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6LqQAAAAASUVORK5CYII=', 'base64')
const audio = Buffer.from('RIFF-draft-reference-audio')
const retained = '素材已保留在此浏览器，可稍后继续创作。'

async function seedDraft(page: Page) {
  const uploads: Array<{ path: string; body: Buffer }> = []
  const submissions: Array<Record<string, unknown>> = []
  await page.addInitScript(() => {
    if (!localStorage.getItem('draft-fixture-seeded')) {
      localStorage.setItem('s2v_access_token', 'draft-fixture-access')
      localStorage.setItem('s2v_refresh_token', 'draft-fixture-refresh')
      localStorage.setItem('draft-fixture-seeded', '1')
    }
  })
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const method = route.request().method()
    const userId = route.request().headers().authorization?.includes('other-draft') ? 'u_other_draft' : 'u_draft'
    const responses: Record<string, unknown> = {
      '/auth/me': { id: userId, email: 'draft@example.test', displayName: '草稿测试', workspaceName: '草稿测试', role: 'user', balance: 100 },
      '/client/create/catalog': {
        modes: [
          { id: 'mode_text', inputType: 'text', name: '文生视频', enabled: true },
          { id: 'mode_frames', inputType: 'first_last', name: '首尾帧生成视频', enabled: true },
          { id: 'mode_multi', inputType: 'multi_image', name: '多图生成视频', enabled: true },
        ],
        carriers: [{ id: 'carrier_test', name: '测试原厂' }],
        models: [{ id: 'model_test', carrierId: 'carrier_test', name: '测试模型', inputTypes: ['text', 'first_last', 'multi_image'] }],
      },
      '/client/create/options': { durations: [5, 10], resolutions: ['768P'], aspectRatios: ['16:9', '9:16'], supportsGeneratedAudio: true, minImages: 1, maxImages: 9, defaultDuration: 5, defaultResolution: '768P' },
      '/client/projects': { items: [], currentProjectId: '' },
      '/client/storage/usage': { usedGb: 0, quotaGb: 5, fileCount: 0, projectCount: 0, trashCount: 0 },
      '/client/wallet': { balance: 100, products: [] },
      '/client/tasks': { items: [], total: 0, page: 1, pageSize: 20, counts: { 全部: 0 } },
      '/client/tasks/task_draft': { id: 'task_draft', title: '草稿测试', mode: '首尾帧生成视频', status: '排队中', progress: 0, duration: '5 秒', durationSeconds: 5, resolution: '768P', aspectRatio: '9:16', cost: 2.5, deliveryStatus: 'not_ready', downloadUrl: '', savedToProject: false },
    }
    if (path === '/client/tasks/estimate') {
      const { durationSec } = route.request().postDataJSON() as { durationSec: number }
      return route.fulfill({ json: { available: true, billing: { currency: 'CNY', estimatedTotal: durationSec * 0.5 } } })
    }
    if (method === 'POST' && path.startsWith('/client/uploads')) {
      uploads.push({ path, body: route.request().postDataBuffer()! })
      return route.fulfill({ json: { id: `upload_${uploads.length}`, url: `https://media.example.test/upload_${uploads.length}` } })
    }
    if (method === 'POST' && path === '/client/tasks') {
      submissions.push(route.request().postDataJSON())
      return route.fulfill({ json: { task: { id: 'task_draft' }, order: { id: 'order_draft', amount: 2.5 }, wallet: { balance: 97.5 } } })
    }
    if (method === 'GET' && path in responses) return route.fulfill({ json: responses[path] })
    return route.fulfill({ status: 503, json: { message: 'Outside mocked draft contract' } })
  })
  return { uploads, submissions }
}

async function chooseImage(page: Page, slot: string, name: string, contents = image) {
  await page.getByRole('button', { name: slot, exact: true }).click()
  await page.getByLabel('参考图片文件', { exact: true }).setInputFiles({ name, mimeType: 'image/png', buffer: contents })
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

async function expectImage(page: Page, name: string) {
  const preview = page.getByRole('img', { name, exact: true })
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(1)
}

async function storedFileNames(page: Page, owner = 'u_draft'): Promise<string[]> {
  return page.evaluate((userId) => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open('sub2video.create-draft-files', 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('materials', 'readonly')
      const read = transaction.objectStore('materials').get(userId)
      transaction.oncomplete = () => { database.close(); resolve((read.result || []).map((entry: { file: File }) => entry.file.name)) }
      transaction.onabort = () => { database.close(); reject(transaction.error) }
    }
  }), owner)
}

test('restores keyframes and reference audio after navigation and reload, then submits the original bytes and cleans files', async ({ page }, testInfo) => {
  const fixture = await seedDraft(page)
  const dialogs: string[] = []
  const errors: string[] = []
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss() })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/app/create?mode=first_last', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('画面描述', { exact: true }).fill('保留首尾帧与参考音频')
  await chooseImage(page, '选择首帧', 'first.png')
  await chooseImage(page, '选择尾帧', 'last.png')
  await page.getByRole('combobox', { name: '音频设置', exact: true }).selectOption('reference')
  await page.getByLabel('参考音频文件', { exact: true }).setInputFiles({ name: 'reference.wav', mimeType: 'audio/wav', buffer: audio })
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  await page.getByRole('button', { name: '查看任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/works$/)
  await page.goBack({ waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(/\/app\/create\?mode=first_last$/)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expectImage(page, 'first.png')
  await expectImage(page, 'last.png')
  await expect(page.getByRole('button', { name: 'reference.wav', exact: true })).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('保留首尾帧与参考音频')
  await page.getByLabel('草稿素材保留状态', { exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('restored-materials.png'), fullPage: true })
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toHaveScreenshot('retained-materials.png', { animations: 'disabled' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  expect(fixture.uploads).toHaveLength(0)
  expect(fixture.submissions).toHaveLength(0)
  await expect(page.getByRole('button', { name: '提交生成任务', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '提交生成任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/works\/task_draft$/)
  expect(fixture.uploads.map((upload) => upload.path)).toEqual(['/client/uploads', '/client/uploads', '/client/uploads/reference-audio'])
  expect(fixture.uploads[0].body.includes(image)).toBe(true)
  expect(fixture.uploads[1].body.includes(image)).toBe(true)
  expect(fixture.uploads[2].body.includes(audio)).toBe(true)
  expect(fixture.submissions[0].sourceMeta).toEqual({ first: { type: 'upload', id: 'upload_1' }, last: { type: 'upload', id: 'upload_2' }, audio: { type: 'upload', id: 'upload_3' } })
  await expect.poll(() => storedFileNames(page)).toEqual([])
  expect(await page.evaluate(() => localStorage.getItem('sub2video.create-draft.u_draft'))).toBeNull()
  expect(dialogs).toEqual([])
  expect(errors).toEqual([])
})

test('keeps multi-image order, replacement bytes and removals after refresh', async ({ page }) => {
  const fixture = await seedDraft(page)
  const replacement = Buffer.concat([image, Buffer.from('replacement')])
  await page.goto('/app/create?mode=multi_image', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('画面描述', { exact: true }).fill('按参考图顺序创作')
  await chooseImage(page, '选择参考图 1', 'same-name.png')
  await page.getByRole('button', { name: '添加参考图', exact: true }).click()
  await chooseImage(page, '选择参考图 2', 'second.png')
  await chooseImage(page, '选择参考图 1', 'same-name.png', replacement)
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expectImage(page, 'same-name.png')
  await expectImage(page, 'second.png')
  await page.getByRole('button', { name: '选择参考图 2', exact: true }).getByRole('button', { name: '清除图片' }).click()
  await page.getByRole('combobox', { name: '音频设置', exact: true }).selectOption('reference')
  await page.getByLabel('参考音频文件', { exact: true }).setInputFiles({ name: 'removed.wav', mimeType: 'audio/wav', buffer: audio })
  await page.getByRole('button', { name: '移除参考音频', exact: true }).click()
  await expect.poll(() => storedFileNames(page)).toEqual(['same-name.png'])
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expectImage(page, 'same-name.png')
  await expect(page.getByRole('img', { name: 'second.png', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'removed.wav', exact: true })).toHaveCount(0)
  await page.getByRole('combobox', { name: '音频设置', exact: true }).selectOption('none')
  await page.getByRole('button', { name: '提交生成任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/works\/task_draft$/)
  expect(fixture.uploads).toHaveLength(1)
  expect(fixture.uploads[0].body.includes(replacement)).toBe(true)
})

test('reports a local storage failure, protects navigation and retries without uploading', async ({ page }) => {
  const fixture = await seedDraft(page)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'materials' && localStorage.getItem('draft-fixture-block-storage') === '1') throw new DOMException('Fixture quota exceeded', 'QuotaExceededError')
      return put.apply(this, args)
    }
  })
  await page.goto('/app/create?mode=multi_image', { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => localStorage.setItem('draft-fixture-block-storage', '1'))
  await chooseImage(page, '选择参考图 1', 'retained-after-retry.png')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText('素材未能保留')
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('button', { name: '查看任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/create/)
  await page.getByRole('button', { name: '重试保留素材', exact: true }).focus()
  await page.evaluate(() => localStorage.removeItem('draft-fixture-block-storage'))
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expectImage(page, 'retained-after-retry.png')
  expect(fixture.uploads).toHaveLength(0)
  expect(fixture.submissions).toHaveLength(0)
  expect(errors).toEqual([])
})

test('isolates local files by account and restores the original account later', async ({ page }) => {
  await seedDraft(page)
  await page.goto('/app/create?mode=multi_image', { waitUntil: 'domcontentloaded' })
  await chooseImage(page, '选择参考图 1', 'private-first-account.png')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  for (const token of ['other-draft-access', 'draft-fixture-access']) {
    await page.evaluate((accessToken) => {
      localStorage.removeItem('s2v_auth_session')
      localStorage.setItem('s2v_access_token', accessToken)
    }, token)
    await page.reload({ waitUntil: 'domcontentloaded' })
    if (token === 'other-draft-access') {
      await expect(page.getByRole('img', { name: 'private-first-account.png', exact: true })).toHaveCount(0)
      await chooseImage(page, '选择参考图 1', 'private-second-account.png')
      await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
    } else {
      await expectImage(page, 'private-first-account.png')
      await expect(page.getByRole('img', { name: 'private-second-account.png', exact: true })).toHaveCount(0)
    }
  }
})

test('keeps a missing reference explicit and prevents submission until its file is selected again', async ({ page }) => {
  const fixture = await seedDraft(page)
  await page.goto('/app/create?mode=multi_image', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('画面描述', { exact: true }).fill('检查素材恢复失败')
  await chooseImage(page, '选择参考图 1', 'missing-later.png')
  await page.getByRole('combobox', { name: '音频设置', exact: true }).selectOption('reference')
  await page.getByLabel('参考音频文件', { exact: true }).setInputFiles({ name: 'missing-later.wav', mimeType: 'audio/wav', buffer: audio })
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('sub2video.create-draft-files', 1)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('materials', 'readwrite')
      transaction.objectStore('materials').delete('u_draft')
      transaction.oncomplete = () => { database.close(); resolve() }
      transaction.onabort = () => { database.close(); reject(transaction.error) }
    }
  }))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText('部分草稿素材未能恢复')
  await expect(page.getByRole('button', { name: '提交生成任务', exact: true })).toBeDisabled()
  await chooseImage(page, '选择参考图 1', 'replacement.png')
  await expect(page.getByRole('button', { name: '提交生成任务', exact: true })).toBeDisabled()
  await page.getByLabel('参考音频文件', { exact: true }).setInputFiles({ name: 'replacement.wav', mimeType: 'audio/wav', buffer: audio })
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  await expect(page.getByRole('button', { name: '提交生成任务', exact: true })).toBeEnabled()
  expect(fixture.uploads).toHaveLength(0)
  expect(fixture.submissions).toHaveLength(0)
})

test('leaving an unchanged tab does not erase files prepared by another tab', async ({ page, context }) => {
  await seedDraft(page)
  await page.goto('/app/create?mode=text', { waitUntil: 'domcontentloaded' })
  const second = await context.newPage()
  await seedDraft(second)
  await second.goto('/app/create?mode=multi_image', { waitUntil: 'domcontentloaded' })
  await chooseImage(second, '选择参考图 1', 'another-tab.png')
  await expect(second.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  await page.getByRole('button', { name: '查看任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/works$/)
  await second.reload({ waitUntil: 'domcontentloaded' })
  await expectImage(second, 'another-tab.png')
})

async function storedDraft(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('sub2video.create-draft.u_draft') || 'null'))
}

test('protects replacement bytes and removed references when an old tab edits its prompt', async ({ page, context }, testInfo) => {
  const fixture = await seedDraft(page)
  const replacement = Buffer.concat([image, Buffer.from('latest-image')])
  const replacementAudio = Buffer.concat([audio, Buffer.from('latest-audio')])
  await page.goto('/app/create?mode=multi_image')
  await page.getByLabel('画面描述', { exact: true }).fill('共同草稿')
  await chooseImage(page, '选择参考图 1', 'same.png')
  await page.getByRole('button', { name: '添加参考图', exact: true }).click()
  await chooseImage(page, '选择参考图 2', 'removed.png')
  await page.getByRole('combobox', { name: '音频设置', exact: true }).selectOption('reference')
  await page.getByLabel('参考音频文件', { exact: true }).setInputFiles({ name: 'same.wav', mimeType: 'audio/wav', buffer: audio })
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  const second = await context.newPage()
  await seedDraft(second)
  await second.goto('/app/create')
  await expectImage(second, 'same.png')
  await chooseImage(second, '选择参考图 1', 'same.png', replacement)
  await second.getByRole('button', { name: '选择参考图 2', exact: true }).getByRole('button', { name: '清除图片' }).click()
  await second.getByLabel('参考音频文件', { exact: true }).setInputFiles({ name: 'same.wav', mimeType: 'audio/wav', buffer: replacementAudio })
  await expect(second.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  const latest = await storedDraft(second)
  await page.getByLabel('画面描述', { exact: true }).fill('旧页尚未保存的描述')
  const notice = page.getByLabel('草稿素材保留状态', { exact: true })
  await expect(notice).toContainText('草稿已在其他标签页更新')
  await expect(page.getByRole('button', { name: '提交生成任务', exact: true })).toBeDisabled()
  await notice.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('draft-conflict.png'), fullPage: true })
  await expect(notice).toHaveScreenshot('conflict-materials.png', { animations: 'disabled' })
  await page.getByRole('button', { name: '读取最新草稿', exact: true }).focus()
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('旧页尚未保存的描述')
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('button', { name: '查看任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/create/)
  expect(await storedDraft(page)).toEqual(latest)
  await page.getByRole('button', { name: '读取最新草稿', exact: true }).focus()
  page.once('dialog', (dialog) => dialog.accept())
  await page.keyboard.press('Enter')
  await expectImage(page, 'same.png')
  await expect(page.getByRole('img', { name: 'removed.png', exact: true })).toHaveCount(0)
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('共同草稿')
  await expect(notice).toContainText(retained)
  await page.reload()
  await expectImage(page, 'same.png')
  await expect(page.getByRole('button', { name: '提交生成任务', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '提交生成任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/works\/task_draft$/)
  expect(fixture.uploads).toHaveLength(2)
  expect(fixture.uploads[0].body.includes(replacement)).toBe(true)
  expect(fixture.uploads[1].body.includes(replacementAudio)).toBe(true)
})

test('does not merge stale settings over a newer prompt and lets the creator resume explicitly', async ({ page, context }) => {
  await seedDraft(page)
  await page.goto('/app/create?mode=text')
  await page.getByLabel('画面描述', { exact: true }).fill('共同描述')
  await expect.poll(async () => (await storedDraft(page))?.prompt).toBe('共同描述')
  const second = await context.newPage()
  await seedDraft(second)
  await second.goto('/app/create')
  await expect(second.getByLabel('画面描述', { exact: true })).toHaveValue('共同描述')
  await second.getByLabel('画面描述', { exact: true }).fill('另一页最新描述')
  await expect.poll(async () => (await storedDraft(second))?.prompt).toBe('另一页最新描述')
  await page.getByRole('combobox', { name: '画幅比例', exact: true }).selectOption('16:9')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText('草稿已在其他标签页更新')
  await page.getByRole('button', { name: '读取最新草稿', exact: true }).focus()
  page.once('dialog', (dialog) => dialog.accept())
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('另一页最新描述')
  await expect(page.getByRole('combobox', { name: '画幅比例', exact: true })).toHaveValue('9:16')
  await page.getByRole('combobox', { name: '画幅比例', exact: true }).selectOption('16:9')
  await expect.poll(async () => (await storedDraft(page))?.ratio).toBe('16:9')
  const dialogs: string[] = []
  second.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss() })
  await second.getByRole('button', { name: '查看任务', exact: true }).click()
  await expect(second).toHaveURL(/\/app\/works$/)
  expect(dialogs).toEqual([])
  await page.reload()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('另一页最新描述')
  await expect(page.getByRole('combobox', { name: '画幅比例', exact: true })).toHaveValue('16:9')
})

test('keeps a same-slot conflict local and never resurrects removed audio', async ({ page, context }) => {
  await seedDraft(page)
  await page.goto('/app/create?mode=multi_image')
  await chooseImage(page, '选择参考图 1', 'original.png')
  await page.getByRole('combobox', { name: '音频设置', exact: true }).selectOption('reference')
  await page.getByLabel('参考音频文件', { exact: true }).setInputFiles({ name: 'removed.wav', mimeType: 'audio/wav', buffer: audio })
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  const second = await context.newPage()
  await seedDraft(second)
  await second.goto('/app/create')
  await expectImage(second, 'original.png')
  await chooseImage(second, '选择参考图 1', 'newest.png')
  await second.getByRole('button', { name: '移除参考音频', exact: true }).click()
  await expect.poll(() => storedFileNames(second)).toEqual(['newest.png'])
  await chooseImage(page, '选择参考图 1', 'unsaved-old-tab.png')
  await expectImage(page, 'unsaved-old-tab.png')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText('草稿已在其他标签页更新')
  await page.getByRole('button', { name: '读取最新草稿', exact: true }).focus()
  page.once('dialog', (dialog) => dialog.accept())
  await page.keyboard.press('Enter')
  await expectImage(page, 'newest.png')
  await expect(page.getByRole('button', { name: 'removed.wav', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '提交生成任务', exact: true })).toBeDisabled()
  await expect.poll(() => storedFileNames(page)).toEqual(['newest.png'])
  await page.reload()
  await expectImage(page, 'newest.png')
  expect((await storedDraft(page)).referenceAudioLocalId).toBeUndefined()
})

test('does not recreate a draft that another tab cleared after confirmed submission', async ({ page, context }) => {
  await seedDraft(page)
  await page.goto('/app/create?mode=multi_image')
  await page.getByLabel('画面描述', { exact: true }).fill('已提交草稿')
  await chooseImage(page, '选择参考图 1', 'submitted.png')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText(retained)
  const second = await context.newPage()
  await seedDraft(second)
  await second.goto('/app/create')
  await expect(second.getByRole('button', { name: '提交生成任务', exact: true })).toBeEnabled()
  await second.getByRole('button', { name: '提交生成任务', exact: true }).click()
  await expect(second).toHaveURL(/\/app\/works\/task_draft$/)
  await expect.poll(() => storedDraft(second)).toBeNull()
  await page.getByLabel('画面描述', { exact: true }).fill('旧页不应复活已提交的素材')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText('草稿已在其他标签页更新')
  await page.getByRole('button', { name: '读取最新草稿', exact: true }).focus()
  page.once('dialog', (dialog) => dialog.accept())
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('')
  await expect(page.getByRole('img', { name: 'submitted.png', exact: true })).toHaveCount(0)
  await expect.poll(() => storedFileNames(page)).toEqual([])
})

test('checks stored metadata before saving even when the storage notification is delayed', async ({ page, context }) => {
  const fixture = await seedDraft(page)
  await page.addInitScript(() => window.addEventListener('storage', (event) => {
    if (event.key === 'sub2video.create-draft.u_draft') event.stopImmediatePropagation()
  }, { capture: true }))
  await page.goto('/app/create?mode=text')
  await page.getByLabel('画面描述', { exact: true }).fill('共同描述')
  await expect.poll(async () => (await storedDraft(page))?.prompt).toBe('共同描述')
  const second = await context.newPage()
  await seedDraft(second)
  await second.goto('/app/create')
  await expect(second.getByLabel('画面描述', { exact: true })).toHaveValue('共同描述')
  await second.getByLabel('画面描述', { exact: true }).fill('另一页已保存')
  await expect.poll(async () => (await storedDraft(second))?.prompt).toBe('另一页已保存')
  await page.getByRole('button', { name: '提交生成任务', exact: true }).click()
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText('草稿已在其他标签页更新')
  expect(fixture.submissions).toEqual([])
  await page.getByRole('combobox', { name: '画幅比例', exact: true }).selectOption('16:9')
  await expect(page.getByLabel('草稿素材保留状态', { exact: true })).toContainText('草稿已在其他标签页更新')
  expect((await storedDraft(page)).prompt).toBe('另一页已保存')
  expect((await storedDraft(page)).ratio).toBe('9:16')
})

test('preserves a newer draft while another tab waits for a confirmed submission response', async ({ page, context }) => {
  await seedDraft(page)
  await page.goto('/app/create?mode=text')
  await page.getByLabel('画面描述', { exact: true }).fill('先提交这一镜')
  await expect.poll(async () => (await storedDraft(page))?.prompt).toBe('先提交这一镜')
  let releaseResponse: () => void = () => {}
  const responseReady = new Promise<void>((resolve) => { releaseResponse = resolve })
  const requestStarted = new Promise<void>((resolve) => {
    void page.route('**/api/v1/client/tasks', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      resolve()
      await responseReady
      await route.fulfill({ json: { task: { id: 'task_draft' }, order: { id: 'order_draft', amount: 2.5 }, wallet: { balance: 97.5 } } })
    })
  })
  const second = await context.newPage()
  await seedDraft(second)
  await second.goto('/app/create')
  await expect(second.getByLabel('画面描述', { exact: true })).toHaveValue('先提交这一镜')
  await page.getByRole('button', { name: '提交生成任务', exact: true }).click()
  await requestStarted
  await second.getByLabel('画面描述', { exact: true }).fill('继续准备下一镜')
  await expect.poll(async () => (await storedDraft(second))?.prompt).toBe('继续准备下一镜')
  releaseResponse()
  await expect(page).toHaveURL(/\/app\/works\/task_draft$/)
  expect((await storedDraft(second)).prompt).toBe('继续准备下一镜')
  await second.reload()
  await expect(second.getByLabel('画面描述', { exact: true })).toHaveValue('继续准备下一镜')
})

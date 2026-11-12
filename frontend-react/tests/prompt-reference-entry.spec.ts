import { expect, test, type Page } from '@playwright/test'
import { emptyDraft } from '../src/features/create/types'
import { removeEmptyPictureTriggers } from '../src/lib/prompt-mentions'
import { fillPrompt, fixtureUser, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')

test('cancelling replacement text preserves the committed cursor for the next toolbar picture reference', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png })
  const original = '镜头缓缓推进，保持主体构图。'
  await fillPrompt(page, '画面描述', original)
  await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑画面描述', exact: true })
  await editor.getByRole('textbox', { name: '提示词内容', exact: true }).fill('取消')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '插入图片引用', exact: true }).click()
  await editor.getByRole('option', { name: '引用@图片1', exact: true }).click()
  await editor.getByRole('button', { name: '应用提示词', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(original + '@图片1')
})
type StoredDraft = { draft: typeof emptyDraft; revision: string }

async function seedDraft(page: Page, prompt: string) {
  await page.evaluate(({ userId, draft }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('drafts')
    request.onerror = () => reject(new Error('Could not open the draft fixture database'))
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('drafts', 'readwrite')
      transaction.objectStore('drafts').put({ draft, revision: 'legacy-trigger' }, userId)
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => { db.close(); reject(new Error('Could not seed the draft fixture')) }
      transaction.onabort = () => { db.close(); reject(new Error('Draft fixture transaction aborted')) }
    }
  }), { userId: fixtureUser.id, draft: { ...emptyDraft, modeId: 'mode_text', prompt } })
}

async function storedDraft(page: Page) {
  return page.evaluate(userId => new Promise<StoredDraft | undefined>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(new Error('Could not open the saved draft'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onsuccess = () => { db.close(); resolve(read.result as StoredDraft | undefined) }
      read.onerror = () => { db.close(); reject(new Error('Could not read the saved draft')) }
    }
  }), fixtureUser.id)
}

test('only standalone empty picture triggers are removed, preserving other text and blank lines', () => {
  expect(removeEmptyPictureTriggers('第一行\n@\n第二行')).toBe('第一行\n第二行')
  expect(removeEmptyPictureTriggers('第一行\r\n \t@ \r\n第二行')).toBe('第一行\r\n第二行')
  expect(removeEmptyPictureTriggers('第一行\n\n@\n\n第二行')).toBe('第一行\n\n\n第二行')
  const otherText = 'creator@example.test\n@图片1\n@图片10\n@已移除图片1\n段落中的 @ 符号\n@@\n'
  expect(removeEmptyPictureTriggers(otherText)).toBe(otherText)
})

test('the empty toolbar reference entry adds a local picture in the same prompt dialog without bare @ text or uploads', async ({ page }) => {
  await mockApi(page)
  const writes: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/v1/client/')) writes.push(new URL(request.url()).pathname)
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '参考 ')
  const trigger = page.getByRole('button', { name: '插入图片引用', exact: true })
  await expect(trigger).toBeEnabled()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '编辑画面描述', exact: true })
  const input = dialog.getByRole('textbox', { name: '提示词内容', exact: true })
  await expect(input).toHaveValue('参考 ')
  await expect(dialog.getByRole('button', { name: '插入图片引用', exact: true })).toHaveCount(0)
  await expect(page.locator('.creation-tools [aria-label="插入图片引用"]')).toHaveCount(1)
  const chooserPromise = page.waitForEvent('filechooser')
  await dialog.getByRole('button', { name: '添加参考图片', exact: true }).click()
  const chooser = await chooserPromise
  await chooser.setFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png })
  await expect(dialog).toBeVisible()
  await expect(input).toHaveValue('参考 ')
  await dialog.getByRole('option', { name: '引用@图片1', exact: true }).click()
  await dialog.getByRole('button', { name: '应用提示词', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('参考 @图片1')
  await expect(page.getByRole('tab', { name: '多图参考', exact: true })).toHaveAttribute('aria-selected', 'true')
  expect(writes).toEqual([])
})

test('legacy local drafts restore without a standalone trigger and cancelling the editor does not write', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/tasks')
  await seedDraft(page, '第一行\n@\n第二行')
  await page.goto('/app/create')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('第一行\n第二行')
  await expect(page.getByRole('button', { name: '展开编辑画面描述', exact: true })).toBeEnabled()
  const beforeCancel = await storedDraft(page)
  await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑画面描述', exact: true })
  await dialog.getByRole('textbox', { name: '提示词内容', exact: true }).fill('取消的修改\n@\n末行')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('第一行\n第二行')
  await page.goto('/app/tasks')
  expect(await storedDraft(page)).toEqual(beforeCancel)
})

test('restoring a draft keeps email addresses and picture mentions intact', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/tasks')
  const prompt = '联系 creator@example.test\n参考 @图片1\n段落中的 @ 符号\n@@\n末尾'
  await seedDraft(page, prompt)
  await page.goto('/app/create')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(prompt)
})

test('applying a new prompt removes only its standalone trigger lines and persists the surrounding text', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑画面描述', exact: true })
  await dialog.getByRole('textbox', { name: '提示词内容', exact: true }).fill('第一行\n@\n第二行\ncreator@example.test\n@图片1')
  await dialog.getByRole('button', { name: '应用提示词', exact: true }).click()
  const expected = '第一行\n第二行\ncreator@example.test\n@图片1'
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(expected)
  await expect.poll(async () => (await storedDraft(page))?.draft.prompt).toBe(expected)
  await page.reload()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(expected)
})

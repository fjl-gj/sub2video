import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const picture = (name: string) => ({ name, mimeType: 'image/png', buffer: png })
const references = ['原参考一.png', '原参考二.png', '原参考三.png']
type SavedReference = { name: string; type: string; id?: string; projectId?: string; sourceTask?: string } | null

async function savedReferences(page: Page) {
  return page.evaluate(userId => new Promise<SavedReference[]>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(new Error('Could not open the saved draft'))
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onerror = () => { db.close(); reject(new Error('Could not read the saved draft')) }
      read.onsuccess = () => {
        const value = read.result as { draft: { images: (File | { name: string; type: string; id: string; projectId?: string; sourceTask?: string } | null)[] } } | undefined
        db.close()
        resolve(value?.draft.images.map(image => !image ? null : image instanceof File ? { name: image.name, type: 'local' } : { name: image.name, type: image.type, id: image.id, projectId: image.projectId, sourceTask: image.sourceTask }) || [])
      }
    }
  }), fixtureUser.id)
}

async function setup(page: Page) {
  await mockApi(page)
  const writes: string[] = []
  const choosers: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/v1/client/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + new URL(request.url()).pathname)
  })
  page.on('filechooser', chooser => choosers.push(chooser.isMultiple() ? 'multiple' : 'single'))
  await page.goto('/app/create')
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toBeEnabled()
  for (const name of references) await page.getByLabel('添加参考图', { exact: true }).setInputFiles(picture(name))
  await expect.poll(async () => (await savedReferences(page)).map(image => image?.name)).toEqual(references)
  return { writes, choosers }
}

async function openPreview(page: Page) {
  await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '图片预览', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

async function chooseLocal(dialog: Locator, name: string | null) {
  const wait = dialog.page().waitForEvent('filechooser')
  await dialog.getByRole('button', { name: '从本地上传', exact: true }).click()
  const chooser = await wait
  expect(chooser.isMultiple()).toBe(false)
  await chooser.setFiles(name ? picture(name) : [])
}

async function expectSourceActions(dialog: Locator) {
  const assets = dialog.getByRole('button', { name: '从资产选择', exact: true })
  const upload = dialog.getByRole('button', { name: '从本地上传', exact: true })
  await expect(assets).toBeVisible()
  await expect(upload).toBeVisible()
  const [first, second] = await Promise.all([assets.boundingBox(), upload.boundingBox()])
  expect(first!.x).toBeLessThan(second!.x)
  expect(first!.y).toBeCloseTo(second!.y, 1)
  expect(first!.height).toBeCloseTo(second!.height, 1)
  const viewport = dialog.page().viewportSize()!
  const frame = await dialog.evaluate(element => {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element)
    return { left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight), bottom: box.bottom - parseFloat(style.paddingBottom) }
  })
  for (const button of await dialog.locator('.creation-material-preview-actions button').all()) {
    const control = (await button.boundingBox())!
    expect(control.x).toBeGreaterThanOrEqual(0)
    expect(control.x + control.width).toBeLessThanOrEqual(viewport.width)
    expect(control.y + control.height).toBeLessThanOrEqual(viewport.height)
    expect(control.x).toBeGreaterThanOrEqual(frame.left - 1)
    expect(control.x + control.width).toBeLessThanOrEqual(frame.right + 1)
    expect(control.y + control.height).toBeLessThanOrEqual(frame.bottom + 1)
  }
}

test('adding a reference chooses an empty slot without uploading and local selection fills only that slot', async ({ page }, info) => {
  const state = await setup(page)
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  const dialog = await openPreview(page)
  await expectSourceActions(dialog)
  const initialBounds = await dialog.boundingBox()
  const add = dialog.getByRole('button', { name: '新增参考图', exact: true })
  await add.focus()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('button', { name: '查看参考图 4', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('group', { name: '图片预览画面' })).toContainText('参考图 4')
  expect(state.choosers).toEqual([])
  await add.click()
  await expect(dialog.getByRole('button', { name: /^查看参考图 / })).toHaveCount(4)
  expect(state.choosers).toEqual([])
  expect((await savedReferences(page)).map(image => image?.name)).toEqual(references)
  const emptyBounds = await dialog.boundingBox()
  for (const axis of ['x', 'y', 'width', 'height'] as const) expect(emptyBounds![axis]).toBeCloseTo(initialBounds![axis], 1)
  await expectSourceActions(dialog)
  await chooseLocal(dialog, null)
  await expect(dialog.getByRole('group', { name: '图片预览画面' })).toContainText('参考图 4')
  expect((await savedReferences(page)).map(image => image?.name)).toEqual(references)
  await chooseLocal(dialog, '本地新增.png')
  await expect(dialog.getByRole('img', { name: '本地新增.png', exact: true })).toBeVisible()
  await expect.poll(() => savedReferences(page)).toEqual([...references.map(name => ({ name, type: 'local' })), { name: '本地新增.png', type: 'local' }])
  await expectSourceActions(dialog)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '管理参考图片', exact: true })).toBeFocused()
  expect(state.writes).toEqual([])
  expect(state.choosers).toEqual(['single', 'single'])
})

test('asset selection fills the pending reference slot, preserves provenance, and cancellation changes nothing', async ({ page }) => {
  const state = await setup(page)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/client/projects/prj_1/assets**', async route => {
    await gate
    return route.fulfill({ json: { items: [{ id: 'ast_folder_reference', name: '项目参考.png', type: 'image', folderPath: ['资产', '人物'], sourceTask: 'tsk_folder_source', url: '/api/v1/client/projects/prj_1/files/ast_folder_reference' }] } })
  })
  await page.route('**/api/v1/client/projects/prj_1/files/ast_folder_reference', route => route.fulfill({ contentType: 'image/png', body: png }))
  try {
    let preview = await openPreview(page)
    await preview.getByRole('button', { name: '新增参考图', exact: true }).click()
    await preview.getByRole('button', { name: '从资产选择', exact: true }).click()
    const assets = page.getByRole('dialog', { name: '从资产中选择', exact: true })
    await expect(assets.getByRole('region', { name: '资产浏览内容' })).toHaveAttribute('aria-busy', 'true')
    await page.keyboard.press('Escape')
    await expect(assets).not.toBeVisible()
    release()
    expect((await savedReferences(page)).map(image => image?.name)).toEqual(references)
    preview = await openPreview(page)
    await preview.getByRole('button', { name: '新增参考图', exact: true }).click()
    await preview.getByRole('button', { name: '从资产选择', exact: true }).click()
    await assets.getByRole('button', { name: '项目参考.png', exact: true }).click()
    await expect(assets).not.toBeVisible()
    await expect.poll(() => savedReferences(page)).toEqual([...references.map(name => ({ name, type: 'local' })), { name: '项目参考.png', type: 'asset', id: 'ast_folder_reference', projectId: 'prj_1', sourceTask: 'tsk_folder_source' }])
    expect(state.choosers).toEqual([])
    expect(state.writes).toEqual([])
  } finally { release() }
})

test('the explicit local source replaces the selected last frame while preserving the first frame', async ({ page }, info) => {
  await mockApi(page)
  const writes: string[] = []
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/v1/client/') && request.method() !== 'GET') writes.push(request.url()) })
  await page.goto('/app/create')
  await page.getByRole('tab', { name: '首尾帧', exact: true }).click()
  await page.getByLabel('首帧图片', { exact: true }).setInputFiles(picture('保留首帧.png'))
  await page.getByLabel('尾帧图片', { exact: true }).setInputFiles(picture('原尾帧.png'))
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  await page.getByRole('button', { name: '预览尾帧图片', exact: true }).click()
  const preview = page.getByRole('dialog', { name: '图片预览', exact: true })
  await expect(preview.getByRole('button', { name: '新增参考图', exact: true })).toHaveCount(0)
  await expectSourceActions(preview)
  await chooseLocal(preview, null)
  await expect(preview.getByRole('img', { name: '原尾帧.png', exact: true })).toBeVisible()
  await chooseLocal(preview, '新尾帧.png')
  await expect(preview.getByRole('img', { name: '新尾帧.png', exact: true })).toBeVisible()
  await expect.poll(() => savedReferences(page)).toEqual([{ name: '保留首帧.png', type: 'local' }, { name: '新尾帧.png', type: 'local' }])
  expect(writes).toEqual([])
})

test('visual empty reference slot presents two explicit source actions', async ({ page }) => {
  const state = await setup(page)
  const dialog = await openPreview(page)
  await dialog.getByRole('button', { name: '新增参考图', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '查看参考图 4', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: '新增参考图', exact: true }).evaluate(element => element.blur())
  await page.evaluate(() => document.fonts.ready)
  await expectSourceActions(dialog)
  await expect(dialog).toHaveScreenshot('reference-source-choices.png', { animations: 'disabled' })
  expect(state.choosers).toEqual([])
  expect(state.writes).toEqual([])
})

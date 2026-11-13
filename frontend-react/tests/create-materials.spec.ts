import { expect, test, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { fillPrompt, fixtureTask, mockApi } from './fixtures'

const firstPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkAgMAAABEYtQBAAAADFBMVEXV5e5kiZzz2aAAAACxpHrGAAAAhUlEQVR42rXOPQ6AIAyGYTHp4uTCJTwFR8CE7z4exdFwSsWWn3Y1diG8CU+Zpr8nm/ucDx2WfOqw5etzGFBn11IwH/PR/BFJ3x2gAwFBBQ9oBGBk7QQjqRMvQlXyJcRyxkYUxInExIMQZDtxCPJQCGBHXYZxQiNkYiPqNKIHmOBsIBsMgRsWcUzHXvysdwAAAABJRU5ErkJggg==', 'base64')
const lastPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkAgMAAABEYtQBAAAADFBMVEXq2cyaeWv57c8AAAAoOAvlAAAAhUlEQVR42rXOPQ6AIAyGYTHp4uTCJTwFR8CE7z4exdFwSsWWn3Y1diG8CU+Zpr8nm/ucDx2WfOqw5etzGFBn11IwH/PR/BFJ3x2gAwFBBQ9oBGBk7QQjqRMvQlXyJcRyxkYUxInExIMQZDtxCPJQCGBHXYZxQiNkYiPqNKIHmOBsIBsMgRsWcUzHXvysdwAAAABJRU5ErkJggg==', 'base64')
const picture = (name: string, buffer = firstPng) => ({ name, mimeType: 'image/png', buffer })

function clientWrites(page: Page) {
  const writes: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET' && path.startsWith('/api/v1/client/')) writes.push(path)
  })
  return writes
}

async function readyMode(page: Page, mode: '首尾帧' | '多图参考') {
  await page.getByRole('tab', { name: mode, exact: true }).click()
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toBeEnabled()
}

async function expectInlineMaterials(page: Page) {
  const toolbar = page.locator('.creation-composer-toolbar')
  const tools = toolbar.locator('.creation-tools')
  const materials = tools.locator('.creation-materials')
  const [toolbarBox, row, stack, upload, assets] = await Promise.all([
    toolbar.boundingBox(),
    tools.boundingBox(),
    materials.boundingBox(),
    tools.getByRole('button', { name: '添加本地参考图片', exact: true }).boundingBox(),
    tools.getByRole('button', { name: '插入图片引用', exact: true }).boundingBox(),
  ])
  expect(row!.height).toBeCloseTo(44, 1)
  expect(stack!.height).toBeCloseTo(44, 1)
  const center = stack!.y + stack!.height / 2
  for (const control of [upload!, assets!]) {
    expect(Math.abs(control.y + control.height / 2 - center)).toBeLessThanOrEqual(.5)
  }
  const viewport = page.viewportSize()!
  for (const box of [toolbarBox!, row!, stack!, upload!, assets!]) {
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  }
  expect(row!.x).toBeGreaterThanOrEqual(toolbarBox!.x)
  expect(row!.x + row!.width).toBeLessThanOrEqual(toolbarBox!.x + toolbarBox!.width)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  return stack!.height
}

test('stacked references share the upload toolbar row and preview without writes or losing focus', async ({ page }, testInfo) => {
  await mockApi(page)
  const writes = clientWrites(page)
  await page.goto('/app/create')
  const sizes = testInfo.project.name === 'mobile'
    ? [{ width: 390, height: 844 }, { width: 320, height: 568 }]
    : [page.viewportSize()!]
  for (const viewport of sizes) {
    await page.setViewportSize(viewport)
    await page.getByRole('tab', { name: '文生视频', exact: true }).click()
    await readyMode(page, '多图参考')
    const empty = await expectInlineMaterials(page)
    for (let index = 0; index < 5; index++) {
      await page.getByLabel('添加参考图', { exact: true }).setInputFiles(picture(`reference-${index + 1}.png`, index % 2 ? lastPng : firstPng))
    }
    const loaded = await expectInlineMaterials(page)
    expect(loaded).toBeCloseTo(empty, 1)
    const trigger = page.getByRole('button', { name: '管理参考图片', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '图片预览', exact: true })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '查看参考图 5', exact: true }).click()
    await expect(dialog.getByRole('img', { name: 'reference-5.png', exact: true })).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await expect(dialog.getByRole('img', { name: 'reference-4.png', exact: true })).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(dialog.getByRole('img', { name: 'reference-5.png', exact: true })).toBeVisible()
    const bounds = await dialog.boundingBox()
    expect(bounds!.x).toBeGreaterThanOrEqual(8)
    expect(bounds!.y).toBeGreaterThanOrEqual(8)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width - 8)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 8)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
  expect(writes).toEqual([])
})

test('first-frame removal and replacement invalidate the quote without shifting the last frame', async ({ page }, testInfo) => {
  await mockApi(page)
  const writes = clientWrites(page)
  const uploadedNames: string[] = []
  await page.route('**/api/v1/client/uploads', route => {
    const body = route.request().postDataBuffer()?.toString('utf8') || ''
    const name = body.match(/filename="([^"]+)"/)?.[1] || ''
    uploadedNames.push(name)
    return route.fulfill({ status: 201, json: { id: name === 'replacement-first.png' ? 'upl_replacement_first' : 'upl_preserved_last' } })
  })
  await page.route(/\/api\/v1\/client\/tasks$/, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    expect(route.request().postDataJSON().sourceMeta).toEqual({
      first: { type: 'upload', id: 'upl_replacement_first' },
      last: { type: 'upload', id: 'upl_preserved_last' },
    })
    return route.fulfill({ status: 201, json: { task: { id: 'tsk_material_frames' } } })
  })
  await page.goto('/app/create')
  await readyMode(page, '首尾帧')
  const sizes = testInfo.project.name === 'mobile'
    ? [{ width: 320, height: 568 }, { width: 390, height: 844 }]
    : [page.viewportSize()!]
  for (const viewport of sizes) {
    await page.setViewportSize(viewport)
    await expectInlineMaterials(page)
  }
  await page.getByLabel('首帧图片', { exact: true }).setInputFiles(picture('first.png'))
  await page.getByLabel('尾帧图片', { exact: true }).setInputFiles(picture('last.png', lastPng))
  for (const viewport of sizes) {
    await page.setViewportSize(viewport)
    await expectInlineMaterials(page)
  }
  await fillPrompt(page, '画面描述', '首尾画面之间的连续变化')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  const first = page.getByRole('button', { name: '预览首帧图片', exact: true })
  await first.click()
  const dialog = page.getByRole('dialog', { name: '图片预览', exact: true })
  await expect(dialog.getByRole('img', { name: 'first.png', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '下一张图片', exact: true }).click()
  await expect(dialog.getByRole('img', { name: 'last.png', exact: true })).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(dialog.getByRole('img', { name: 'first.png', exact: true })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(dialog.getByRole('img', { name: 'last.png', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(first).toBeFocused()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  expect(writes).toEqual(['/api/v1/client/tasks/estimate'])
  await first.click()
  await dialog.getByRole('button', { name: '移除首帧图片', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'last.png', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '预估费用', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  await first.click()
  const chooserWait = page.waitForEvent('filechooser')
  await dialog.getByRole('button', { name: '从本地上传', exact: true }).click()
  const chooser = await chooserWait
  await chooser.setFiles(picture('replacement-first.png'))
  await expect(dialog.getByRole('img', { name: 'replacement-first.png', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_material_frames$/)
  expect(uploadedNames.sort()).toEqual(['last.png', 'replacement-first.png'])
})

test('removing the middle reference preserves the remaining asset and upload identities in order', async ({ page }) => {
  await mockApi(page)
  let uploads = 0
  await page.route('**/api/v1/client/tasks/tsk_material_original', route => route.fulfill({ json: {
    ...fixtureTask, id: 'tsk_material_original', mode: '多图参考', modeId: 'mode_multi', prompt: '沿用已有引用',
    durationSec: 6, resolution: '768p', aspectRatio: '16:9',
    sourceMeta: { refs: [{ type: 'asset', id: 'ast_first' }, { type: 'asset', id: 'ast_middle' }, { type: 'upload', id: 'upl_last' }] },
  } }))
  await page.route(/\/api\/v1\/client\/(assets\/(ast_first|ast_middle)|uploads\/upl_last)$/, route => route.fulfill({ contentType: 'image/png', body: firstPng }))
  await page.route('**/api/v1/client/uploads', route => { uploads++; return route.fulfill({ status: 500 }) })
  await page.route(/\/api\/v1\/client\/tasks$/, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    expect(route.request().postDataJSON().sourceMeta).toEqual({ refs: [{ type: 'asset', id: 'ast_first' }, { type: 'upload', id: 'upl_last' }] })
    return route.fulfill({ status: 201, json: { task: { id: 'tsk_material_owned' } } })
  })
  await page.goto('/app/create?fromTask=tsk_material_original')
  await page.getByRole('button', { name: '应用原参数', exact: true }).click()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '图片预览', exact: true })
  await dialog.getByRole('button', { name: '查看参考图 2', exact: true }).click()
  await dialog.getByRole('button', { name: '移除参考图 2', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_material_owned$/)
  expect(uploads).toBe(0)
})

test('an already open preview becomes read-only when another tab updates the draft', async ({ page, context }) => {
  await mockApi(page)
  const writes = clientWrites(page)
  await page.goto('/app/create')
  await readyMode(page, '多图参考')
  await page.getByLabel('添加参考图', { exact: true }).setInputFiles(picture('preserved.png'))
  await fillPrompt(page, '画面描述', '预览中的原草稿')
  // Follow a real navigation path to finish saving before the second editor opens.
  if ((page.viewportSize()?.width ?? 1440) < 768) await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  await page.getByRole('link', { name: '任务', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks$/)
  await page.goto('/app/create')
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('预览中的原草稿')
  const other = await context.newPage()
  await mockApi(other)
  try {
    await other.goto('/app/create')
    await expect(other.getByLabel('画面描述', { exact: true })).toHaveValue('预览中的原草稿')
    await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '图片预览', exact: true })
    await expect(dialog.getByRole('img', { name: 'preserved.png', exact: true })).toBeVisible()
    await fillPrompt(other, '画面描述', '另一页面保存的新草稿')
    await expect(dialog.getByRole('button', { name: '从本地上传', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '从资产选择', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '移除参考图 1', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '新增参考图', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('alert')).toContainText('草稿已在其他页面更新')
    expect(writes).toEqual([])
  } finally { await other.close() }
})

for (const mode of ['首尾帧', '多图参考'] as const) {
  test(`visual compact ${mode} materials and image preview`, async ({ page }) => {
    await mockApi(page)
    await page.goto('/app/create')
    await readyMode(page, mode)
    const firstLast = mode === '首尾帧'
    if (firstLast) {
      await page.getByLabel('首帧图片', { exact: true }).setInputFiles(picture('first-frame.png'))
      await page.getByLabel('尾帧图片', { exact: true }).setInputFiles(picture('last-frame.png', lastPng))
    } else {
      for (let i = 0; i < 4; i++) await page.getByLabel('添加参考图', { exact: true }).setInputFiles(picture(`reference-${i + 1}.png`, i % 2 ? lastPng : firstPng))
    }
    await fillPrompt(page, '画面描述', '清晨的海岸，镜头缓缓推近。')
    await page.getByLabel('画面描述', { exact: true }).evaluate(element => element.blur())
    await page.evaluate(() => document.fonts.ready)
    const slug = firstLast ? 'first-last' : 'multi'
    await expect(page).toHaveScreenshot(`client-create-${slug}-materials.png`, { fullPage: true, animations: 'disabled' })
    await page.getByRole('button', { name: firstLast ? '预览首帧图片' : '管理参考图片', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '图片预览', exact: true })
    if (!firstLast) await dialog.getByRole('button', { name: '查看参考图 1', exact: true }).click()
    await expect(dialog.getByRole('img', { name: firstLast ? 'first-frame.png' : 'reference-1.png', exact: true })).toBeVisible()
    if (!firstLast) {
      await dialog.locator('img').evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())))
      // Touch focus may scroll the leading padding; capture the same rail start.
      const thumbnails = dialog.locator('.creation-material-preview-thumbs')
      await thumbnails.evaluate(element => { element.scrollLeft = 0 })
      await expect.poll(() => thumbnails.evaluate(element => element.scrollLeft)).toBe(0)
    }
    await expect(dialog).toHaveScreenshot(`client-create-${slug}-preview.png`, {
      animations: 'disabled',
      stylePath: fileURLToPath(new URL('./template-snapshot.css', import.meta.url)),
    })
  })
}

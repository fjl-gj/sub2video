import { expect, test } from '@playwright/test'
import { fillPrompt, mockApi } from './fixtures'

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6sV0AAAAASUVORK5CYII=', 'base64')

test('adding a local reference from text mode keeps the prompt and waits for generation confirmation', async ({ page }) => {
  await mockApi(page)
  let uploads = 0
  let tasks = 0
  await page.route('**/api/v1/client/uploads', route => { uploads++; return route.fulfill({ status: 201, json: { id: 'upl_reference' } }) })
  await page.route(/\/api\/v1\/client\/tasks$/, route => {
    if (route.request().method() === 'POST') tasks++
    return route.fallback()
  })
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '保留这段提示词，加入一个参考画面')
  await expect(page.getByRole('tab', { name: '文生视频', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles({ name: 'camera-reference.png', mimeType: 'image/png', buffer: image })
  await expect(page.getByRole('tab', { name: '多图参考', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('img', { name: 'camera-reference.png', exact: true })).toBeVisible()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('保留这段提示词，加入一个参考画面')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  expect(uploads).toBe(0)
  expect(tasks).toBe(0)
})

test('attachment controls reuse owned assets without uploading and task creation still requires confirmation', async ({ page }) => {
  await mockApi(page)
  let uploads = 0
  let tasks = 0
  await page.route('**/api/v1/client/projects/prj_1/assets**', route => route.fulfill({ json: { items: [{ id: 'ast_camera_reference', name: '镜头参考.png', type: 'image', url: '/api/v1/client/projects/prj_1/files/ast_camera_reference' }] } }))
  await page.route('**/api/v1/client/projects/prj_1/files/ast_camera_reference', route => {
    expect(route.request().headers().authorization).toBe('Bearer fixture-access')
    return route.fulfill({ contentType: 'image/png', body: image })
  })
  await page.route('**/api/v1/client/uploads', route => { uploads++; return route.fulfill({ status: 500 }) })
  await page.route(/\/api\/v1\/client\/tasks$/, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    tasks++
    expect(route.request().postDataJSON()).toMatchObject({ modeId: 'mode_multi', prompt: '使用自己收藏的参考画面', sourceMeta: { refs: [{ type: 'asset', id: 'ast_camera_reference' }] } })
    expect(route.request().headers()['idempotency-key']).toBeTruthy()
    return route.fulfill({ status: 201, json: { task: { id: 'tsk_reference_tool' } } })
  })
  await page.goto('/app/create')
  await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible()
  const documentOrigin = await page.evaluate(() => performance.timeOrigin)
  await page.evaluate(() => Reflect.set(window, 'submitWorkspace', document.querySelector('.workspace-shell')))
  await fillPrompt(page, '画面描述', '使用自己收藏的参考画面')
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
  await page.getByRole('button', { name: '从资产选择', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('从资产中选择')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '管理参考图片', exact: true })).toBeFocused()
  await page.getByRole('button', { name: '管理参考图片', exact: true }).click()
  await page.getByRole('button', { name: '从资产选择', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('从资产中选择')
  await page.getByRole('button', { name: /镜头参考\.png/ }).click()
  await expect(page.getByRole('tab', { name: '多图参考', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('img', { name: '镜头参考.png', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '管理参考图片', exact: true })).toBeFocused()
  await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue('使用自己收藏的参考画面')
  expect(tasks).toBe(0)
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  expect(tasks).toBe(0)
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_reference_tool$/)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentOrigin)
  expect(await page.evaluate(() => Reflect.get(window, 'submitWorkspace') === document.querySelector('.workspace-shell'))).toBe(true)
  expect(uploads).toBe(0)
  expect(tasks).toBe(1)
})

test('creation preferences support keyboard selection, invalidate the quote and return focus on close', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await fillPrompt(page, '画面描述', '检查当前镜头的时长和费用')
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  const preferences = page.getByRole('button', { name: '创作偏好', exact: true })
  await preferences.click()
  const duration = page.getByRole('combobox', { name: '时长', exact: true })
  await expect(duration).toContainText('6 秒')
  await duration.click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(duration).toContainText('10 秒')
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeDisabled()
  await expect(page.getByText('等待预估', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(duration).toHaveCount(0)
  await expect(preferences).toBeFocused()
  await expect(preferences).toContainText('10 秒')
})

test('mobile preferences keep their heading and close control inside the viewport while content scrolls', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport)
    await page.getByRole('tab', { name: '多图参考', exact: true }).click()
    await page.getByRole('button', { name: '创作偏好', exact: true }).click()
    await page.getByRole('switch', { name: '自动生成音频', exact: true }).check()
    const panel = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
    const heading = panel.getByRole('heading', { name: '创作偏好', exact: true })
    const close = panel.getByRole('button', { name: '收起创作偏好', exact: true })
    await expect(panel).toBeVisible()
    await expect.poll(async () => panel.evaluate(element => {
      const box = element.getBoundingClientRect()
      return box.top >= 8 && box.bottom <= window.innerHeight - 8 && box.left >= 8 && box.right <= window.innerWidth - 8
    })).toBe(true)
    for (const control of [heading, close]) {
      const box = await control.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.y).toBeGreaterThanOrEqual(8)
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - 8)
    }
    await panel.locator('.creation-preferences-body').evaluate(element => { element.scrollTop = element.scrollHeight })
    const referenceAudio = page.getByLabel('参考音频（可选）', { exact: true })
    await expect(referenceAudio).toBeVisible()
    const panelBox = await panel.boundingBox()
    const audioBox = await referenceAudio.boundingBox()
    expect(audioBox!.y).toBeGreaterThanOrEqual(panelBox!.y)
    expect(audioBox!.y + audioBox!.height).toBeLessThanOrEqual(panelBox!.y + panelBox!.height)
    const closeAfterScroll = await close.boundingBox()
    expect(closeAfterScroll!.y).toBeGreaterThanOrEqual(8)
    expect(closeAfterScroll!.y + closeAfterScroll!.height).toBeLessThanOrEqual(viewport.height - 8)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await close.click()
    await expect(panel).toHaveCount(0)
  }
})

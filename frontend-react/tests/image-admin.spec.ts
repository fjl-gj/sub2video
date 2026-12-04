import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nSIAAAAASUVORK5CYII=', 'base64')
const imageSettings = {
  revision: 1, enabled: false, baseUrl: 'https://image.example.test/v1', apiKeyConfigured: true,
  models: [{ id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', enabled: false,
    sizes: ['1024x1024', '1536x1024'], qualities: ['low', 'medium'], supportsReference: false,
    prices: [] as { size: string; quality: string; pricePerImage: number }[] }],
}
const imageTask = {
  ...fixtureTask, id: 'tsk_image', title: '雾中的山谷', kind: 'image', mode: '文生图', duration: '',
  durationSec: 0, resolution: '', cost: 1.2, thumbUrl: '/api/v1/test-image.png',
  imageParams: { modelId: 'gpt-image-2.6-flare', modelCode: 'gpt-image-2.6-flare', size: '1024x1024', quality: 'low', count: 1 },
  results: [{ id: 'result_image', url: '/api/v1/test-image.png', downloadUrl: '/api/v1/test-image.png', mimeType: 'image/png', width: 1024, height: 1024 }],
  prompt: '薄雾覆盖山谷，清晨的光线。', aspectRatio: '1:1', generateAudio: false,
  refundAmount: 0, failureReason: '', executionWaiting: false, deliveryStatus: 'ready',
  downloadUrl: '/api/v1/test-image.png', createdAt: '2026-11-11T02:00:00Z', updatedAt: '2026-11-11T02:01:00Z',
}

async function settingsApi(page: Page, reject = false, models = imageSettings.models) {
  await mockApi(page, { portal: 'admin' })
  let settings = { ...structuredClone(imageSettings), models: structuredClone(models) }
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/v1/admin/image-settings', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: settings })
    const body = route.request().postDataJSON() as typeof settings & { apiKey?: string }
    writes.push(body)
    if (reject) return route.fulfill({ status: 409, json: { message: '图片配置已被更新，请重新读取后核对。' } })
    if (settings.apiKeyConfigured && body.baseUrl.replace(/\/+$/, '') !== settings.baseUrl.replace(/\/+$/, '') && !body.apiKey?.trim())
      return route.fulfill({ status: 400, json: { message: '更换接口地址时必须重新填写密钥。' } })
    settings = { ...body, revision: settings.revision + 1, apiKeyConfigured: true }
    delete (settings as Record<string, unknown>).apiKey
    const result = { ...settings }
    delete (result as Record<string, unknown>).apiKey
    return route.fulfill({ json: result })
  })
  return writes
}

async function openImageSettings(page: Page) {
  await page.goto('/admin/suppliers')
  await page.getByRole('button', { name: '图片配置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '平台生成配置', exact: true })
  await expect(dialog.getByRole('tab', { name: '图片生成', exact: true })).toHaveAttribute('data-state', 'active')
  await expect(dialog.getByLabel('Image API 地址', { exact: true })).toBeVisible()
  return dialog
}

async function editImageModel(page: Page, id: string) {
  await page.getByRole('button', { name: `图片模型 ${id} 的设置`, exact: true }).click()
  await page.getByRole('menuitem', { name: '编辑模型与售价', exact: true }).click()
  return page.getByRole('dialog', { name: '图片模型与售价', exact: true })
}

async function clientImageApi(page: Page) {
  await mockApi(page)
  const writes: { path: string; body: unknown }[] = []
  await page.route('**/api/v1/client/tasks?*', route => route.fulfill({ json: {
    items: [imageTask, fixtureTask], total: 2, page: 1, pageSize: 10,
    counts: { 全部: 2, 排队中: 0, 生成中: 0, 已完成: 2, 失败: 0 },
  } }))
  await page.route('**/api/v1/client/tasks/tsk_image**', route => route.fulfill({ json: imageTask }))
  await page.route('**/api/v1/test-image.png', route => route.fulfill({ body: png, contentType: 'image/png' }))
  await page.route('**/api/v1/client/tasks/tsk_image/save-to-project', route => {
    writes.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() })
    return route.fulfill({ json: { path: ['资产', '素材'], fileInfo: { id: 'file_image', type: 'image' } } })
  })
  return writes
}

test('image settings keep the configured key write-only and require an explicit configuration save', async ({ page }) => {
  const writes = await settingsApi(page)
  const dialog = await openImageSettings(page)
  await expect(dialog.getByLabel('Image API 密钥', { exact: true })).toHaveValue('')
  await expect(dialog).toContainText('已配置，留空保持。')
  await expect(dialog.getByRole('button', { name: '保存图片配置', exact: true })).toBeDisabled()
  expect(writes).toEqual([])
  await dialog.getByRole('checkbox', { name: '我已核对接口与图片售价，保存后影响后续新任务', exact: true }).check()
  await dialog.getByRole('button', { name: '保存图片配置', exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({ revision: 1, enabled: false, baseUrl: 'https://image.example.test/v1' })
  expect(writes[0]).not.toHaveProperty('apiKey')
  expect(writes[0]).not.toHaveProperty('apiKeyConfigured')
  await expect(dialog.getByLabel('Image API 密钥', { exact: true })).toHaveValue('')
})

test('the supplier page opens image settings directly and keeps the ordinary platform entry independent', async ({ page }) => {
  const writes = await settingsApi(page)
  let dialog = await openImageSettings(page)
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: '平台配置', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '平台生成配置', exact: true })
  await expect(dialog.getByRole('tab', { name: '模型目录', exact: true })).toHaveAttribute('data-state', 'active')
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: '图片配置', exact: true }).click()
  await expect(dialog.getByRole('tab', { name: '图片生成', exact: true })).toHaveAttribute('data-state', 'active')
  await expect(dialog.getByLabel('Image API 地址', { exact: true })).toBeVisible()
  expect(writes).toEqual([])
})

test('image model settings expose pricing and a confirmed enable or disable action', async ({ page }) => {
  const writes = await settingsApi(page)
  const configuration = await openImageSettings(page)
  await configuration.getByRole('button', { name: '图片模型 gpt-image-2.6-flare 的设置', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: '编辑模型与售价', exact: true })).toBeVisible()
  await page.getByRole('menuitem', { name: '启用模型', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '图片模型与售价', exact: true })
  await expect(editor.getByRole('checkbox', { name: '启用此图片模型', exact: true })).toBeChecked()
  await expect(editor.getByRole('button', { name: '保存图片配置', exact: true })).toBeDisabled()
  expect(writes).toEqual([])
  await editor.getByRole('button', { name: '返回图片配置', exact: true }).click()
  await configuration.getByRole('button', { name: '图片模型 gpt-image-2.6-flare 的设置', exact: true }).click()
  await page.getByRole('menuitem', { name: '停用模型', exact: true }).click()
  await expect(editor.getByRole('checkbox', { name: '启用此图片模型', exact: true })).not.toBeChecked()
  await editor.getByRole('checkbox', { name: '我已核对接口与图片售价，保存后影响后续新任务', exact: true }).check()
  await editor.getByRole('button', { name: '保存图片配置', exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].models).toMatchObject([{ enabled: false }])
})

test('changing a configured image endpoint requires a freshly supplied key', async ({ page }) => {
  const writes = await settingsApi(page)
  const dialog = await openImageSettings(page)
  await dialog.getByLabel('Image API 地址', { exact: true }).fill('https://new-image.example.test/v1')
  await expect(dialog).toContainText('接口地址已修改，请重新输入对应接口的密钥。')
  await dialog.getByRole('checkbox', { name: '我已核对接口与图片售价，保存后影响后续新任务', exact: true }).check()
  await expect(dialog.getByRole('button', { name: '保存图片配置', exact: true })).toBeDisabled()
  expect(writes).toEqual([])
  await dialog.getByLabel('Image API 密钥', { exact: true }).fill('fixture-new-endpoint-key')
  await dialog.getByRole('checkbox', { name: '我已核对接口与图片售价，保存后影响后续新任务', exact: true }).check()
  await dialog.getByRole('button', { name: '保存图片配置', exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({ baseUrl: 'https://new-image.example.test/v1', apiKey: 'fixture-new-endpoint-key' })
  await expect(dialog.getByLabel('Image API 密钥', { exact: true })).toHaveValue('')
})

test('an enabled image model needs an explicit positive price and a valid capability combination', async ({ page }) => {
  const writes = await settingsApi(page)
  await openImageSettings(page)
  const dialog = await editImageModel(page, 'gpt-image-2.6-flare')
  await dialog.getByRole('checkbox', { name: '启用此图片模型', exact: true }).check()
  await expect(dialog.getByRole('alert')).toContainText('请为启用的模型设置售价')
  await dialog.getByRole('button', { name: '添加图片售价', exact: true }).click()
  await dialog.getByLabel('售价 1 单价（元／张）', { exact: true }).fill('1.20')
  await dialog.getByRole('checkbox', { name: '我已核对接口与图片售价，保存后影响后续新任务', exact: true }).check()
  await dialog.getByRole('button', { name: '保存图片配置', exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].models).toMatchObject([{ enabled: true, prices: [{ size: '1024x1024', quality: 'low', pricePerImage: 1.2 }] }])
})

test('a conflicting image configuration keeps the typed values and requires rereading instead of overwriting', async ({ page }) => {
  const writes = await settingsApi(page, true)
  const dialog = await openImageSettings(page)
  await dialog.getByLabel('Image API 密钥', { exact: true }).fill('fixture-replacement-key')
  await dialog.getByRole('checkbox', { name: '我已核对接口与图片售价，保存后影响后续新任务', exact: true }).check()
  await dialog.getByRole('button', { name: '保存图片配置', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('图片配置已被更新，请重新读取后核对。')
  await expect(dialog.getByLabel('Image API 密钥', { exact: true })).toHaveValue('fixture-replacement-key')
  expect(writes).toHaveLength(1)
})

test('narrow image settings keep tabs and model editing inside the dialog without horizontal scrolling', async ({ page }) => {
  const models = ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']
    .map(id => ({ ...structuredClone(imageSettings.models[0]), id, name: id.replace('gpt-image-', 'GPT Image ') }))
  await settingsApi(page, false, models)
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const dialog = await openImageSettings(page)
    await page.evaluate(() => document.fonts.ready)
    const tabs = dialog.getByRole('tab')
    await expect(tabs).toHaveCount(4)
    for (const tab of await tabs.all()) await expect(tab).toHaveCSS('height', '44px')
    const modelList = dialog.getByRole('list', { name: '图片模型', exact: true })
    await expect(modelList.getByRole('listitem')).toHaveCount(5)
    for (const model of models) {
      const edit = dialog.getByRole('button', { name: `图片模型 ${model.id} 的设置`, exact: true })
      await edit.scrollIntoViewIfNeeded()
      await expect(edit).toHaveCSS('height', '44px')
      const buttonBox = await edit.boundingBox()
      const dialogBox = await dialog.boundingBox()
      expect(buttonBox).not.toBeNull()
      expect(dialogBox).not.toBeNull()
      expect(buttonBox!.x).toBeGreaterThanOrEqual(dialogBox!.x)
      expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width)
      expect(buttonBox!.y).toBeGreaterThanOrEqual(dialogBox!.y)
      expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height)
    }
    expect(await dialog.evaluate(element => [element, ...element.querySelectorAll('*')].filter(item => {
      const box = item.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && /^(auto|scroll)$/.test(getComputedStyle(item).overflowX) && item.scrollWidth > item.clientWidth + 1
    }).length)).toBe(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
    const editor = await editImageModel(page, models[0].id)
    const add = editor.getByRole('button', { name: '添加图片售价', exact: true })
    await add.scrollIntoViewIfNeeded()
    await expect(add).toBeInViewport()
    await add.click()
    const remove = editor.getByRole('button', { name: '移除图片售价 1', exact: true })
    for (const control of [editor.getByLabel('售价 1 尺寸', { exact: true }), editor.getByLabel('售价 1 质量', { exact: true }), editor.getByLabel('售价 1 单价（元／张）', { exact: true }), remove]) {
      await control.scrollIntoViewIfNeeded()
      await expect(control).toHaveCSS('height', '44px')
      const controlBox = await control.boundingBox()
      const editorBox = await editor.boundingBox()
      expect(controlBox).not.toBeNull()
      expect(editorBox).not.toBeNull()
      expect(controlBox!.x).toBeGreaterThanOrEqual(editorBox!.x)
      expect(controlBox!.x + controlBox!.width).toBeLessThanOrEqual(editorBox!.x + editorBox!.width)
      expect(controlBox!.y).toBeGreaterThanOrEqual(editorBox!.y)
      expect(controlBox!.y + controlBox!.height).toBeLessThanOrEqual(editorBox!.y + editorBox!.height)
    }
    expect(await editor.evaluate(element => [element, ...element.querySelectorAll('*')].filter(item => {
      const box = item.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && /^(auto|scroll)$/.test(getComputedStyle(item).overflowX) && item.scrollWidth > item.clientWidth + 1
    }).length)).toBe(0)
    await remove.click()
    await expect(editor.getByRole('group', { name: '图片售价 1', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(editor).not.toBeVisible()
  }
})

test('the unified task list displays image results as images and preserves video links', async ({ page }) => {
  await clientImageApi(page)
  await page.goto('/app/tasks')
  const image = page.getByRole('link', { name: '查看 雾中的山谷', exact: true })
  await expect(image.getByRole('img', { name: '雾中的山谷', exact: true })).toBeVisible()
  await expect(image.locator('video')).toHaveCount(0)
  await page.getByRole('button', { name: '雾中的山谷 的操作', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: '重新配置', exact: true })).toHaveAttribute('href', /\/app\/create\/image\?fromTask=tsk_image/)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('link', { name: fixtureTask.title, exact: true })).toHaveAttribute('href', '/app/tasks/tsk_1')
})

test('image task details preview and download an image and save it through the existing asset workflow', async ({ page }) => {
  const writes = await clientImageApi(page)
  await page.goto('/app/tasks/tsk_image')
  await expect(page.getByRole('img', { name: '雾中的山谷', exact: true })).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)
  await expect(page.getByText('自动音频', { exact: true })).toHaveCount(0)
  await expect(page.getByText('图片模型', { exact: true })).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载图片', exact: true }).click()
  expect((await downloadPromise).suggestedFilename()).toBe('雾中的山谷.png')
  await page.getByRole('button', { name: '保存到资产', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '保存到资产', exact: true })
  await expect(dialog).toContainText('选择项目和已有文件夹。保存后可在资产中查看。')
  await expect(dialog.getByRole('navigation', { name: '保存目录路径', exact: true })).toHaveText('项目根目录资产素材')
  await dialog.getByRole('button', { name: '保存图片', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes).toEqual([{ path: '/api/v1/client/tasks/tsk_image/save-to-project', body: { projectId: 'prj_1', folderPath: ['资产', '素材'] } }])
})

test('image submission reconciliation only permits a confirmed not-accepted refund', async ({ page }) => {
  await mockApi(page, { portal: 'admin' })
  const pending = { ...imageTask, status: '生成中', progress: 0, upstreamStatus: 'SUBMIT_UNKNOWN', submitUncertain: true, providerRequestId: 'request_trace', upstreamTaskId: '', supplierCode: 'image_api', pricePerSec: 0, costPerSec: 0 }
  const writes: unknown[] = []
  await page.route('**/api/v1/admin/tasks?*', route => route.fulfill({ json: { items: [pending], total: 1, page: 1, pageSize: 20 } }))
  await page.route('**/api/v1/admin/tasks/tsk_image', route => route.fulfill({ json: pending }))
  await page.route('**/api/v1/admin/tasks/tsk_image/reconcile', route => {
    writes.push(route.request().postDataJSON())
    return route.fulfill({ json: { task: { id: 'tsk_image', status: '失败' }, refund: 1.2 } })
  })
  await page.goto('/admin/tasks')
  await page.getByRole('button', { name: '查看任务 tsk_image', exact: true }).click()
  await expect(page.getByText('图片尺寸', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '核对上游任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '核对提交结果', exact: true })
  await expect(dialog.getByRole('combobox', { name: '核对结果', exact: true })).toContainText('供应商确认未受理：退款')
  await expect(dialog.getByLabel('已核实的上游任务号', { exact: true })).toHaveCount(0)
  await dialog.getByLabel('核对依据（10–1000 字）', { exact: true }).fill('已向供应商核实，此请求未受理且未创建任务。')
  await dialog.getByRole('checkbox', { name: '我已获得供应商确认：当前请求未受理且未创建任务', exact: true }).check()
  await dialog.getByRole('button', { name: '确认未受理并退款', exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({ action: 'refund', confirmed: true })
})

test('visual image configuration remains inside the management dialog', async ({ page }) => {
  await settingsApi(page)
  const dialog = await openImageSettings(page)
  await page.evaluate(() => document.fonts.ready)
  await expect(dialog).toHaveScreenshot('admin-image-configuration.png', { animations: 'disabled' })
})

test('visual image task details use the existing creator components', async ({ page }) => {
  await clientImageApi(page)
  await page.goto('/app/tasks/tsk_image')
  await expect(page.getByRole('img', { name: '雾中的山谷', exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('client-image-task.png', { animations: 'disabled', fullPage: true })
})

import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

type Destination = { projectId: string; folderPath: string[] }
const defaultPath = ['视频', '正片镜头']
const episode = 'EP001_第一集镜头与成片'
const directories = new Map<string, string[]>([
  ['', ['资产', '视频']],
  ['资产', ['素材']],
  ['资产/素材', []],
  ['视频', ['正片镜头', episode]],
  ['视频/正片镜头', []],
  [`视频/${episode}`, ['已选镜头']],
  [`视频/${episode}/已选镜头`, []],
])

async function setup(page: Page) {
  await mockApi(page)
  const state = { writes: [] as Destination[], directoryError: false }
  await page.route('**/api/v1/client/projects?*', route => route.fulfill({ json: {
    items: ['a', 'b'].map(id => ({ id: `prj_save_${id}`, name: id === 'a' ? '我的短片' : '另一部短片', desc: '', createdAt: '2026-11-13', trashed: false, fileCount: 0 })),
    currentProjectId: 'prj_save_a',
  } }))
  await page.route('**/api/v1/client/projects/*/nodes?*', route => {
    if (state.directoryError) return route.fulfill({ status: 503, json: { message: '目录读取失败，请重试' } })
    const path = new URL(route.request().url()).searchParams.get('path') || ''
    if (!directories.has(path)) return route.fulfill({ status: 400, json: { message: '目录不存在' } })
    return route.fulfill({ json: { path: path ? path.split('/') : [], folders: directories.get(path)!.map(name => ({ name, isSystem: false, desc: '', itemCount: 0 })), items: [] } })
  })
  await page.route('**/api/v1/client/tasks/tsk_1/save-to-project', route => {
    const destination = route.request().postDataJSON() as Destination
    state.writes.push(destination)
    return route.fulfill({ json: { path: destination.folderPath } })
  })
  await page.goto('/app/tasks/tsk_1')
  await page.getByRole('button', { name: '保存到资产', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '保存到资产', exact: true })
  await expect(dialog.getByRole('button', { name: '保存成片', exact: true })).toBeEnabled()
  return { state, dialog }
}

async function enter(dialog: Locator, name: string) {
  const button = dialog.getByRole('button', { name: `进入文件夹 ${name}`, exact: true })
  await button.focus()
  await dialog.page().keyboard.press('Enter')
  await expect(dialog.getByRole('region', { name: '保存目录内容', exact: true })).toBeFocused()
  await expect(dialog.getByRole('region', { name: '保存目录内容', exact: true })).toHaveAttribute('aria-busy', 'false')
}

test('saving an owned task uses the selected nested directory and opens that exact asset location', async ({ page }) => {
  const { state, dialog } = await setup(page)
  await dialog.getByRole('button', { name: '项目根目录', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '保存成片', exact: true })).toBeDisabled()
  await expect(dialog.getByText('请选择一个文件夹。', { exact: true })).toBeVisible()
  await enter(dialog, '视频')
  await enter(dialog, episode)
  await enter(dialog, '已选镜头')
  await dialog.getByRole('button', { name: '保存成片', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(state.writes).toEqual([{ projectId: 'prj_save_a', folderPath: ['视频', episode, '已选镜头'] }])
  const link = page.getByRole('link', { name: '在资产中查看', exact: true })
  await expect(link).toBeVisible()
  const location = new URL((await link.getAttribute('href'))!, 'http://fixture.test')
  expect(location.searchParams.get('project')).toBe('prj_save_a')
  expect(location.searchParams.get('folder')).toBe(`视频/${episode}/已选镜头`)
})

test('changing project resets the directory and ignores a late response from the previous project', async ({ page }) => {
  const { state, dialog } = await setup(page)
  await dialog.getByRole('button', { name: '视频', exact: true }).click()
  await enter(dialog, episode)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/client/projects/prj_save_b/nodes?*', async route => {
    await pending
    return route.fulfill({ json: { path: defaultPath, folders: [{ name: '迟到的目录', isSystem: false, desc: '', itemCount: 0 }], items: [] } })
  })
  const chooseProject = async (name: string) => {
    await dialog.getByRole('combobox', { name: '目标项目', exact: true }).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  try {
    await chooseProject('另一部短片')
    await expect(dialog.getByRole('region', { name: '保存目录内容', exact: true })).toHaveAttribute('aria-busy', 'true')
    await expect(dialog.getByRole('button', { name: '保存成片', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('navigation', { name: '保存目录路径', exact: true })).toHaveText('项目根目录视频正片镜头')
    await chooseProject('我的短片')
    release()
    await expect(dialog.getByRole('button', { name: '保存成片', exact: true })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: '进入文件夹 迟到的目录', exact: true })).toHaveCount(0)
    await dialog.getByRole('button', { name: '保存成片', exact: true }).click()
    expect(state.writes).toEqual([{ projectId: 'prj_save_a', folderPath: defaultPath }])
  } finally { release() }
})

test('a failed directory read keeps save disabled and cancellation never creates an asset', async ({ page }) => {
  const { state, dialog } = await setup(page)
  state.directoryError = true
  await dialog.getByRole('button', { name: '项目根目录', exact: true }).click()
  await expect(dialog.getByText('目录读取失败，请重试', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '保存成片', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(state.writes).toEqual([])
})

test('visual task save directory chooser keeps directory navigation and actions reachable', async ({ page }, info) => {
  const { state, dialog } = await setup(page)
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  await dialog.getByRole('button', { name: '视频', exact: true }).click()
  await enter(dialog, episode)
  await page.evaluate(() => document.fonts.ready)
  for (const name of ['取消', '保存成片']) {
    const button = dialog.getByRole('button', { name, exact: true })
    await expect(button).toBeInViewport()
  }
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  const path = info.outputPath('task-save-directory.png')
  await dialog.screenshot({ path, animations: 'disabled' })
  await info.attach('task-save-directory', { path, contentType: 'image/png' })
  await expect(dialog).toHaveScreenshot('task-save-directory.png', { animations: 'disabled' })
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(state.writes).toEqual([])
})

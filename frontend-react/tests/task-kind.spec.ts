import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

const records = Array.from({ length: 24 }, (_, index) => ({
  ...fixtureTask,
  id: `tsk_kind_${index + 1}`,
  title: `${index % 2 === 0 ? '图片' : '视频'}任务 ${index + 1}`,
  kind: index % 2 === 0 ? 'image' : 'video',
  mode: index % 2 === 0 ? '图片创作' : '文生视频',
  status: index % 4 === 0 ? '失败' : '已完成',
  imageParams: index % 2 === 0 ? { modelId: 'gpt-image-2.6-flare', modelCode: 'gpt-image-2.6-flare', size: '1536x1024', quality: 'low', count: 1 } : undefined,
}))
type Portal = 'client' | 'admin'
const pathFor = (portal: Portal) => portal === 'client' ? '/app/tasks' : '/admin/tasks'
const filters = (page: Page) => page.getByRole('group', { name: '按任务类型筛选', exact: true })

function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

async function mockTasks(page: Page, portal: Portal, delayedKind?: { kind: string; ready: Promise<void> }) {
  await mockApi(page, { portal })
  const requests: URL[] = []
  await page.route(`**/api/v1/${portal}/tasks**`, async route => {
    const url = new URL(route.request().url())
    if (url.pathname !== `/api/v1/${portal}/tasks`) return route.fallback()
    requests.push(url)
    if (url.searchParams.get('kind') === delayedKind?.kind) await delayedKind.ready
    const selectedKind = url.searchParams.get('kind')
    const keyword = url.searchParams.get('keyword') || ''
    const status = url.searchParams.get('status')
    const scoped = records.filter(item => (!selectedKind || item.kind === selectedKind) && (!keyword || item.title.includes(keyword)))
    const counts = Object.fromEntries(['全部', '排队中', '生成中', '已完成', '失败'].map(value => [value, value === '全部' ? scoped.length : scoped.filter(item => item.status === value).length]))
    const matches = scoped.filter(item => !status || item.status === status)
    const currentPage = Number(url.searchParams.get('page') || 1)
    const size = Number(url.searchParams.get('pageSize') || 10)
    return route.fulfill({ json: { items: matches.slice((currentPage - 1) * size, currentPage * size), page: currentPage, pageSize: size, total: matches.length, counts } })
  })
  return requests
}

for (const portal of ['client', 'admin'] as const) {
  test(`${portal} task type deep link and filters use server kind and survive refresh`, async ({ page }) => {
    const requests = await mockTasks(page, portal)
    await page.goto(`${pathFor(portal)}?kind=image`)
    await expect(filters(page).getByRole('button', { name: 'AI-Image', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
    await expect(page.getByText('视频任务 2', { exact: true })).toHaveCount(0)
    expect(requests.at(-1)?.searchParams.get('kind')).toBe('image')
    await page.reload()
    await expect(filters(page).getByRole('button', { name: 'AI-Image', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
    await filters(page).getByRole('button', { name: 'AI-Video', exact: true }).click()
    await expect(page).toHaveURL(/kind=video/)
    await expect(page.getByText('视频任务 2', { exact: true })).toBeVisible()
    await expect(page.getByText('图片任务 1', { exact: true })).toHaveCount(0)
    expect(requests.at(-1)?.searchParams.get('kind')).toBe('video')
    await filters(page).getByRole('button', { name: '全部', exact: true }).click()
    await expect(page).not.toHaveURL(/kind=/)
    await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
    expect(requests.at(-1)?.searchParams.has('kind')).toBe(false)
    expect(requests.some(url => url.searchParams.get('kind') === 'all')).toBe(false)
  })

  test(`${portal} changing task kind resets pagination and retains inert results while loading`, async ({ page }) => {
    const response = gate()
    const requests = await mockTasks(page, portal, { kind: 'image', ready: response.ready })
    let documents = 0
    page.on('request', request => { if (request.resourceType() === 'document') documents += 1 })
    const results = portal === 'client' ? page.getByRole('region', { name: '任务列表', exact: true }) : page.getByRole('region', { name: '管理端任务列表', exact: true })
    const retained = portal === 'client' ? page.locator('.task-tile').first() : results.getByRole('row').nth(1)
    try {
      await page.goto(pathFor(portal))
      await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: '下一页', exact: true }).click()
      await expect.poll(() => requests.at(-1)?.searchParams.get('page')).toBe('2')
      await expect(results).toHaveAttribute('aria-busy', 'false')
      await retained.evaluate(element => Reflect.set(window, 'retainedKindTask', element))
      await page.locator('.workspace-shell').evaluate(element => Reflect.set(window, 'retainedKindShell', element))
      await filters(page).getByRole('button', { name: 'AI-Image', exact: true }).click()
      await expect.poll(() => requests.at(-1)?.searchParams.get('kind')).toBe('image')
      expect(requests.at(-1)?.searchParams.get('page')).toBe('1')
      await expect(results).toHaveAttribute('aria-busy', 'true')
      expect(await retained.evaluate(element => element === Reflect.get(window, 'retainedKindTask'))).toBe(true)
      expect(await retained.evaluate(element => !!element.closest('[inert]'))).toBe(true)
      expect(await page.locator('.workspace-shell').evaluate(element => element === Reflect.get(window, 'retainedKindShell'))).toBe(true)
      await expect(page.getByText('正在加载…', { exact: true })).toHaveCount(0)
      expect(documents).toBe(1)
      response.release()
      await expect(results).toHaveAttribute('aria-busy', 'false')
      await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
      if (portal === 'client') await expect(page.locator('.task-filters').getByRole('button', { name: /^全部/ })).toContainText('12')
      expect(documents).toBe(1)
    } finally {
      response.release()
    }
  })

  test(`${portal} status and search preserve task kind and narrow counts in the same scope`, async ({ page }) => {
    const requests = await mockTasks(page, portal)
    await page.goto(`${pathFor(portal)}?kind=image`)
    await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
    if (portal === 'client') {
      await page.locator('.task-filters').getByRole('button', { name: /^失败/ }).click()
      await page.getByRole('textbox', { name: '搜索全部任务', exact: true }).fill('图片任务 1')
    } else {
      await page.getByRole('combobox', { name: '任务状态', exact: true }).click()
      await page.getByRole('option', { name: '失败', exact: true }).click()
      await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('图片任务 1')
      await page.getByRole('button', { name: '搜索任务', exact: true }).click()
    }
    await expect.poll(() => requests.at(-1)?.searchParams.get('keyword')).toBe('图片任务 1')
    expect(requests.at(-1)?.searchParams.get('kind')).toBe('image')
    expect(requests.at(-1)?.searchParams.get('status')).toBe('失败')
    expect(requests.at(-1)?.searchParams.get('page')).toBe('1')
    await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
    await expect(page.getByText('视频任务 2', { exact: true })).toHaveCount(0)
    if (portal === 'client') await expect(page.locator('.task-filters').getByRole('button', { name: /^全部/ })).toContainText('6')
  })

  test(`${portal} task type controls remain reachable on a narrow phone without document overflow`, async ({ page }) => {
    await mockTasks(page, portal)
    await page.setViewportSize({ width: 320, height: 844 })
    await page.goto(`${pathFor(portal)}?kind=image`)
    await expect(page.getByText('图片任务 1', { exact: true })).toBeVisible()
    for (const name of ['全部', 'AI-Image', 'AI-Video']) {
      const button = filters(page).getByRole('button', { name, exact: true })
      await expect(button).toBeVisible()
      await expect(button).toHaveCSS('height', '44px')
      const box = await button.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(320)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  })
}

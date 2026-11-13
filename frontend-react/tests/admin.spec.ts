import { expect, test, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

async function openNavigation(page: Page) {
  if (
    (page.viewportSize()?.width ?? 1440) < 768 &&
    !(await page.locator('[data-sidebar="content"]').isVisible())
  ) {
    await page.getByRole('button', { name: '展开或收起导航' }).click()
  }
  return page.locator('[data-sidebar="content"] a')
}

async function logInToManagement(page: Page, email = fixtureUser.email) {
  await page.getByLabel('邮箱', { exact: true }).fill(email)
  await page.getByLabel('密码', { exact: true }).fill('Fixture123!')
  await expect(page.getByRole('button', { name: '登录管理端', exact: true })).toBeDisabled()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '登录管理端', exact: true }).click()
}

for (const [portal, path, title, entries] of [
  ['client', '/app/create', '视频创作', ['创作', '任务', '资产', '回收站', '钱包']],
  ['admin', '/admin/suppliers', '供应商', ['供应商', '客户', '任务']],
] as const) {
  test(`${portal} navigation has its own entries and no cross-portal account action`, async ({ page }) => {
    await mockApi(page, { portal })
    await page.goto(path)
    const heading = page.getByRole('heading', { name: title, exact: true })
    await expect(heading).toBeVisible()
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready
      const sample = 'Sub2Video 768P'
      const faces = await document.fonts.load('500 14px "Geist"', sample)
      return faces.length > 0 && faces.every(face => face.status === 'loaded') &&
        document.fonts.check('500 14px "Geist"', sample)
    })
    expect(loaded).toBe(true)
    const family = await page.locator('body').evaluate(element => getComputedStyle(element).fontFamily)
    expect(family.split(',')[0].replace(/["']/g, '').trim()).toBe('Geist')
    expect(await page.locator('body').evaluate(element => getComputedStyle(element).fontSynthesis)).toBe('none')
    for (const control of [heading, portal === 'admin'
      ? page.getByRole('button', { name: '刷新', exact: true })
      : page.getByLabel('画面描述', { exact: true })]) {
      expect(await control.evaluate(element => getComputedStyle(element).fontFamily)).toBe(family)
    }
    const navigation = await openNavigation(page)
    await expect(navigation).toHaveCount(entries.length)
    await expect(navigation).toHaveText([...entries])
    await page.getByRole('button', { name: /林默/ }).click()
    await expect(page.getByRole('menuitem', { name: '退出登录', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /进入管理端|前往用户端/ })).toHaveCount(0)
    await expect(page.getByRole('link', { name: /进入管理端|前往用户端|返回客户端/ })).toHaveCount(0)
  })
}

test('non-admin users see an explicit refusal and can sign in with a management account', async ({
  page,
}) => {
  await mockApi(page, { admin: false })
  let signedInAdmin = false
  const adminUser = { ...fixtureUser, id: 'usr_admin', email: 'admin@example.test' }
  await page.route('**/api/v1/auth/me', route => route.fulfill({
    json: signedInAdmin ? adminUser : { ...fixtureUser, role: 'user' },
  }))
  await page.route('**/api/v1/auth/login', async route => {
    expect(route.request().postDataJSON()).toEqual({ email: adminUser.email, password: 'Fixture123!' })
    signedInAdmin = true
    await route.fulfill({ json: {
      token: { accessToken: 'management-access', refreshToken: 'management-refresh' },
      user: adminUser,
    } })
  })
  const adminRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/v1/admin/'))
      adminRequests.push(request.url())
  })
  await page.goto('/admin/customers')
  await expect(page).toHaveURL(/\/admin\/customers$/)
  await expect(page.getByRole('heading', { name: '需要管理员账号', exact: true })).toBeVisible()
  await expect(page.getByText(`当前登录：${fixtureUser.email}`, { exact: true })).toBeVisible()
  expect(adminRequests).toEqual([])

  await expect(page.getByRole('link', { name: '返回客户端', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: '登录管理账号', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === '/admin/login' && url.searchParams.get('redirect') === '/admin/customers')
  await expect(page.getByRole('heading', { name: '管理端登录', exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveText('当前账号没有管理权限，请使用管理员账号登录。')
  expect(adminRequests).toEqual([])

  await logInToManagement(page, adminUser.email)
  await expect(page).toHaveURL(/\/admin\/customers$/)
  await expect(page.getByRole('heading', { name: '客户', exact: true })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: fixtureUser.email })).toBeVisible()
  expect(signedInAdmin).toBe(true)
  expect(adminRequests.some(url => new URL(url).pathname === '/api/v1/admin/customers')).toBe(true)
})

test('an unauthenticated management deep link keeps its destination through login', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.goto('/admin/customers')
  await expect(page).toHaveURL(url => url.pathname === '/admin/login' && url.searchParams.get('redirect') === '/admin/customers')
  await expect(page.getByRole('heading', { name: '管理端登录', exact: true })).toBeVisible()
  await logInToManagement(page)
  await expect(page).toHaveURL(/\/admin\/customers$/)
  await expect(page.getByRole('heading', { name: '客户', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: '客户', exact: true })).toBeVisible()
})

for (const [scenario, destination] of [
  ['without a destination', undefined],
  ['with an external destination', 'https://outside.example.test/admin/customers'],
  ['with a client destination', '/app/wallet'],
  ['with a normalized client destination', '/admin/../app/wallet'],
] as const) {
  test(`management login defaults to suppliers ${scenario}`, async ({ page }) => {
    await mockApi(page, { anonymous: true })
    await page.goto(`/admin/login${destination ? `?${new URLSearchParams({ redirect: destination })}` : ''}`)
    await expect(page.getByRole('heading', { name: '管理端登录', exact: true })).toBeVisible()
    await logInToManagement(page)
    await expect(page).toHaveURL(/\/admin\/suppliers$/)
    await expect(page.getByRole('heading', { name: '供应商', exact: true })).toBeVisible()
    const navigation = await openNavigation(page)
    await expect(navigation).toHaveText(['供应商', '客户', '任务'])
  })
}

test('editing a supplier without a new credential preserves its existing credential', async ({
  page,
}) => {
  await mockApi(page)
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/v1/admin/suppliers/sup_1', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    writes.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({
      json: {
        id: 'sup_1',
        code: 'autodl',
        name: 'AutoDL',
        baseUrl: 'https://supplier.example.test',
        enabled: true,
        hasToken: true,
      },
    })
  })
  await page.goto('/admin/suppliers')
  await page.getByRole('button', { name: '编辑 AutoDL', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('更新凭据')).toHaveValue('')
  await dialog.getByLabel('供应商名称', { exact: true }).fill('AutoDL Studio')
  await dialog.getByRole('button', { name: '保存供应商', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ name: 'AutoDL Studio', enabled: true })
  expect(writes[0]).not.toHaveProperty('token')
})

test('a cancelled supplier credential is cleared before opening the editor again', async ({
  page,
}) => {
  await mockApi(page)
  const writes: string[] = []
  page.on('request', (request) => {
    if (
      request.method() === 'PATCH' &&
      new URL(request.url()).pathname.includes('/admin/suppliers/')
    )
      writes.push(request.method())
  })
  await page.goto('/admin/suppliers')
  await page.getByRole('button', { name: '编辑 AutoDL', exact: true }).click()
  await page
    .getByRole('dialog')
    .getByLabel('更新凭据')
    .fill('fixture-only-unused-credential')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: '取消', exact: true })
    .click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await page.getByRole('button', { name: '编辑 AutoDL', exact: true }).click()
  await expect(page.getByRole('dialog').getByLabel('更新凭据')).toHaveValue('')
  expect(writes).toEqual([])
})

test('supplier activation changes require confirmation', async ({ page }) => {
  await mockApi(page)
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/v1/admin/suppliers/sup_1', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    writes.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({
      json: {
        id: 'sup_1',
        code: 'autodl',
        name: 'AutoDL',
        enabled: false,
        hasToken: true,
      },
    })
  })
  await page.goto('/admin/suppliers')
  await page.getByRole('button', { name: '停用 AutoDL', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '停用供应商？' })).toBeVisible()
  expect(writes).toEqual([])
  await page
    .getByRole('dialog')
    .getByRole('button', { name: '取消', exact: true })
    .click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  expect(writes).toEqual([])
  await page.getByRole('button', { name: '停用 AutoDL', exact: true }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: '确认', exact: true })
    .click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  expect(writes).toEqual([{ enabled: false }])
})

test('a rejected supplier save keeps the form open and reports the server error', async ({
  page,
}) => {
  await mockApi(page)
  await page.route('**/api/v1/admin/suppliers', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await route.fulfill({
      status: 400,
      json: { code: 'BAD_REQUEST', message: '供应商标识已存在' },
    })
  })
  await page.goto('/admin/suppliers')
  await page.getByRole('button', { name: '添加供应商', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('供应商名称', { exact: true }).fill('测试供应商')
  await dialog.getByLabel('供应商标识', { exact: true }).fill('autodl')
  await dialog.getByRole('button', { name: '保存供应商', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('供应商标识已存在')
  await expect(dialog.getByLabel('供应商名称', { exact: true })).toHaveValue(
    '测试供应商',
  )
  await expect(
    dialog.getByRole('button', { name: '保存供应商', exact: true }),
  ).toBeEnabled()
})

test('customer search sends the filter to the server and opens the customer record', async ({
  page,
}) => {
  await mockApi(page)
  await page.goto('/admin/customers')
  await expect(
    page.getByRole('row').filter({ hasText: 'creator@example.test' }),
  ).toBeVisible()
  await page
    .getByRole('textbox', { name: '搜索客户', exact: true })
    .fill('creator@example.test')
  const searchRequest = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return (
      url.pathname === '/api/v1/admin/customers' &&
      url.searchParams.get('keyword') === 'creator@example.test'
    )
  })
  await page.getByRole('button', { name: '搜索客户', exact: true }).click()
  const url = new URL((await searchRequest).url())
  expect(url.searchParams.get('page')).toBe('1')
  expect(url.searchParams.get('pageSize')).toBe('20')
  await page
    .getByRole('row')
    .filter({ hasText: 'creator@example.test' })
    .getByRole('button', { name: /查看/ })
    .click()
  await expect(page.getByRole('dialog', { name: '客户资料' })).toBeVisible()
  await expect(
    page.getByRole('dialog').getByText('creator@example.test', { exact: true }),
  ).toBeVisible()
})

test('task filters are sent together and details keep internal snapshots hidden', async ({
  page,
}) => {
  await mockApi(page)
  await page.route('**/api/v1/admin/tasks/tsk_1', async (route) => {
    await route.fulfill({
      json: {
        id: 'tsk_1',
        title: '海边的一镜',
        mode: '文生视频',
        status: '已完成',
        progress: 100,
        resolution: '768P',
        durationSec: 6,
        cost: 0.18,
        user: '创作者',
        userEmail: 'creator@example.test',
        supplierCode: 'autodl',
        upstreamStatus: 'SUCCESS',
        createdAt: '2026-11-10T02:00:00Z',
        updatedAt: '2026-11-10T02:01:00Z',
        resultUrl: 'https://upstream.example.test/private-result',
        routeSnapshot: { token: 'fixture-hidden-route-credential' },
      },
    })
  })
  await page.goto('/admin/tasks')
  const statusRequest = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return (
      url.pathname === '/api/v1/admin/tasks' &&
      url.searchParams.get('status') === '已完成'
    )
  })
  await page.getByRole('combobox', { name: '任务状态' }).click()
  await page.getByRole('option', { name: '已完成', exact: true }).click()
  await statusRequest
  await page
    .getByRole('textbox', { name: '搜索任务', exact: true })
    .fill('海边')
  const searchRequest = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return (
      url.pathname === '/api/v1/admin/tasks' &&
      url.searchParams.get('keyword') === '海边'
    )
  })
  await page.getByRole('button', { name: '搜索任务', exact: true }).click()
  const url = new URL((await searchRequest).url())
  expect(url.searchParams.get('status')).toBe('已完成')
  expect(url.searchParams.get('page')).toBe('1')
  await page
    .getByRole('button', { name: '查看任务 tsk_1', exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: '任务详情' })
  await expect(dialog.getByText('海边的一镜', { exact: true })).toBeVisible()
  await expect(
    dialog.getByText('creator@example.test', { exact: true }),
  ).toBeVisible()
  await expect(dialog).not.toContainText('private-result')
  await expect(dialog).not.toContainText('fixture-hidden-route-credential')
})

test('task pagination requests and displays the next server page', async ({
  page,
}) => {
  await mockApi(page)
  await page.route('**/api/v1/admin/tasks?*', async (route) => {
    const current = Number(
      new URL(route.request().url()).searchParams.get('page') || 1,
    )
    await route.fulfill({
      json: {
        page: current,
        pageSize: 20,
        total: 21,
        items: [
          {
            id: current === 1 ? 'tsk_1' : 'tsk_21',
            title: current === 1 ? '第一页任务' : '下一页任务',
            mode: '文生视频',
            status: '已完成',
            progress: 100,
            resolution: '768P',
            durationSec: 6,
            cost: 0.18,
            user: '创作者',
            userEmail: 'creator@example.test',
            provider: 'autodl',
            time: '11-10 10:00',
          },
        ],
      },
    })
  })
  await page.goto('/admin/tasks')
  await expect(page.getByText('第一页任务', { exact: true })).toBeVisible()
  const nextPage = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return (
      url.pathname === '/api/v1/admin/tasks' &&
      url.searchParams.get('page') === '2'
    )
  })
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await nextPage
  await expect(page.getByText('下一页任务', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: '下一页', exact: true }),
  ).toBeDisabled()
})

test('visual management login', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.goto('/admin/login')
  await expect(page.getByRole('heading', { name: '管理端登录', exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  if ((page.viewportSize()?.width ?? 1440) >= 1024) {
    const artwork = page.getByRole('complementary', { name: '创作影像展示' }).locator('img')
    await expect(artwork).toHaveCount(1)
    await artwork.evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())))
  }
  await expect(page).toHaveScreenshot('admin-login.png', {
    fullPage: true,
    animations: 'disabled',
  })
})

test('visual management permission', async ({ page }) => {
  await mockApi(page, { admin: false })
  await page.goto('/admin/customers')
  await expect(page.getByRole('heading', { name: '需要管理员账号', exact: true })).toBeVisible()
  await expect(page.getByText(`当前登录：${fixtureUser.email}`, { exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('admin-permission.png', {
    fullPage: true,
    animations: 'disabled',
  })
})

for (const [path, title, snapshot] of [
  ['/admin/suppliers', '供应商', 'admin-suppliers.png'],
  ['/admin/customers', '客户', 'admin-customers.png'],
  ['/admin/tasks', '任务', 'admin-tasks.png'],
] as const) {
  test(`visual ${title}`, async ({ page }) => {
    await mockApi(page)
    await page.goto(path)
    await expect(
      page.getByRole('heading', { name: title, exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: '刷新', exact: true }),
    ).toBeEnabled()
    await expect(page.getByRole('row')).toHaveCount(2)
    const width = await page.evaluate(() => ({
      body: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(width.body).toBeLessThanOrEqual(width.viewport)
    await expect(page).toHaveScreenshot(snapshot, {
      fullPage: true,
      animations: 'disabled',
    })
  })
}

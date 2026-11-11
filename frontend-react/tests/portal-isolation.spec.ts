import { expect, test, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

type Portal = 'client' | 'admin'
const portals = {
  client: {
    login: '/auth/login', path: '/app/wallet', title: '钱包', loginTitle: '登录', submit: '登录',
    user: { ...fixtureUser, id: 'usr_client_portal', email: 'client@example.test', displayName: '客户端成员', role: 'user' },
    access: 'client-portal-access', refresh: 'client-portal-refresh',
  },
  admin: {
    login: '/admin/login', path: '/admin/customers', title: '客户', loginTitle: '管理端登录', submit: '登录管理端',
    user: { ...fixtureUser, id: 'usr_admin_portal', email: 'admin@example.test', displayName: '管理端成员', role: 'admin' },
    access: 'admin-portal-access', refresh: 'admin-portal-refresh',
  },
} as const

async function preparePortalPage(page: Page) {
  await mockApi(page, { anonymous: true })
  await page.route('**/api/v1/settings/public', route => route.fulfill({
    json: { registrationEnabled: true, emailVerifyEnabled: false, passwordResetEnabled: true },
  }))
  await page.route('**/api/v1/auth/login', async route => {
    const body = route.request().postDataJSON() as { email: string; password: string }
    const identity = Object.values(portals).find(portal => portal.user.email === body.email)
    if (!identity || body.password !== 'Fixture123!') return route.fulfill({ status: 401, json: { message: '测试账号不匹配' } })
    return route.fulfill({ json: {
      user: identity.user,
      token: { accessToken: identity.access, refreshToken: identity.refresh },
    } })
  })
  await page.route('**/api/v1/auth/me', route => {
    const identity = Object.values(portals).find(portal => route.request().headers().authorization === `Bearer ${portal.access}`)
    return identity
      ? route.fulfill({ json: identity.user })
      : route.fulfill({ status: 401, json: { code: 'INVALID_TOKEN' } })
  })
}

async function logIn(page: Page, portal: Portal) {
  const identity = portals[portal]
  await expect(page.getByRole('heading', { name: identity.loginTitle, exact: true })).toBeVisible()
  await page.getByLabel('邮箱', { exact: true }).fill(identity.user.email)
  await page.getByLabel('密码', { exact: true }).fill('Fixture123!')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: identity.submit, exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === identity.path)
  await expect(page.getByRole('heading', { name: identity.title, exact: true })).toBeVisible()
}

async function sessionToken(page: Page, portal: Portal) {
  return page.evaluate(target => JSON.parse(localStorage.getItem(`s2v_${target}_auth_session`) || '{}').accessToken || '', portal)
}

async function openAccount(page: Page, portal: Portal) {
  if ((page.viewportSize()?.width ?? 1440) < 768 && !(await page.locator('[data-sidebar="content"]').isVisible())) {
    await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  }
  await page.getByRole('button', { name: new RegExp(portals[portal].user.displayName) }).click()
  await expect(page.getByText(portals[portal].user.email, { exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /进入管理端|前往用户端/ })).toHaveCount(0)
}

async function closeAccount(page: Page, portal: Portal) {
  await page.keyboard.press('Escape')
  // A closing dropdown still aria-hides the underlying sidebar until its
  // presence is removed. Close each layer only after that removal completes.
  await expect(page.getByRole('menu', { includeHidden: true })).toHaveCount(0)
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    await page.getByRole('link', { name: portals[portal].title, exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true, includeHidden: true })).toHaveCount(0)
  }
  await expect(page).toHaveURL(url => url.pathname === portals[portal].path)
}

for (const portal of ['client', 'admin'] as const) {
  const other: Portal = portal === 'client' ? 'admin' : 'client'
  test(`${portal} login does not unlock ${other} or change its public return links`, async ({ page }) => {
    await preparePortalPage(page)
    await page.goto(`${portals[portal].login}?${new URLSearchParams({ redirect: portals[portal].path })}`)
    await logIn(page, portal)
    expect(await sessionToken(page, portal)).toBe(portals[portal].access)

    // Entering the other address must require its own login, even in one tab.
    await page.goto(portals[other].path)
    await expect(page).toHaveURL(url => url.pathname === portals[other].login && url.searchParams.get('redirect') === portals[other].path)
    await expect(page.getByRole('heading', { name: portals[other].loginTitle, exact: true })).toBeVisible()
    expect(await sessionToken(page, other)).toBe('')
    expect(await sessionToken(page, portal)).toBe(portals[portal].access)

    const prefix = other === 'admin' ? '/admin' : '/auth'
    for (const [link, path, title] of [
      ['服务条款', `${prefix}/terms`, '服务条款'],
      ['隐私政策', `${prefix}/privacy`, '隐私政策'],
    ] as const) {
      await page.getByRole('link', { name: link, exact: true }).click()
      await expect(page).toHaveURL(url => url.pathname === path)
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
      await page.getByRole('link', { name: '返回登录', exact: true }).click()
      await expect(page).toHaveURL(url => url.pathname === portals[other].login)
      await expect(page.getByRole('heading', { name: portals[other].loginTitle, exact: true })).toBeVisible()
    }
    if (other === 'admin') {
      await expect(page.getByRole('link', { name: '忘记密码？', exact: true })).toHaveCount(0)
    } else {
      await page.getByRole('link', { name: '忘记密码？', exact: true }).click()
      await expect(page).toHaveURL(url => url.pathname === '/auth/forgot-password')
      await expect(page.getByRole('heading', { name: '找回密码', exact: true })).toBeVisible()
      await page.getByRole('link', { name: '返回登录', exact: true }).click()
      await expect(page).toHaveURL(url => url.pathname === portals[other].login)
      await page.goto('/auth/reset-password')
      await expect(page.getByRole('heading', { name: '设置新密码', exact: true })).toBeVisible()
      await page.getByRole('link', { name: '返回登录', exact: true }).click()
      await expect(page).toHaveURL(url => url.pathname === portals[other].login)
    }
    expect(await sessionToken(page, portal)).toBe(portals[portal].access)
  })

  test(`SPA navigation from ${portal} to ${other} reloads the document before private requests`, async ({ page }) => {
    await preparePortalPage(page)
    await page.goto(`${portals[portal].login}?${new URLSearchParams({ redirect: portals[portal].path })}`)
    await logIn(page, portal)
    const leakedRequests: string[] = []
    page.on('request', request => {
      const privatePrefix = other === 'admin' ? '/api/v1/admin/' : '/api/v1/client/'
      if (new URL(request.url()).pathname.startsWith(privatePrefix) && request.headers().authorization === `Bearer ${portals[portal].access}`) {
        leakedRequests.push(request.url())
      }
    })

    // TanStack observes the browser history API; this must exercise its route
    // guard rather than navigating directly to a new document with page.goto.
    await page.evaluate(path => {
      Reflect.set(window, 'portalDocumentSentinel', 'original')
      history.pushState(history.state, '', path)
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
    }, portals[other].path)
    await expect(page).toHaveURL(url => url.pathname === portals[other].login && url.searchParams.get('redirect') === portals[other].path)
    await expect(page.getByRole('heading', { name: portals[other].loginTitle, exact: true })).toBeVisible()
    expect(await page.evaluate(() => Reflect.get(window, 'portalDocumentSentinel'))).toBeUndefined()
    expect(await sessionToken(page, portal)).toBe(portals[portal].access)
    expect(await sessionToken(page, other)).toBe('')
    expect(leakedRequests).toEqual([])
  })

  test(`${portal} logout and ${other} expiry preserve the other portal identity`, async ({ page, context }) => {
    const adminPage = await context.newPage()
    const pages = { client: page, admin: adminPage }
    try {
      for (const target of ['client', 'admin'] as const) {
        await preparePortalPage(pages[target])
        await pages[target].goto(portals[target].path)
        await logIn(pages[target], target)
        await openAccount(pages[target], target)
        await closeAccount(pages[target], target)
      }
      expect(await sessionToken(page, 'client')).toBe(portals.client.access)
      expect(await sessionToken(page, 'admin')).toBe(portals.admin.access)

      await openAccount(pages[portal], portal)
      await pages[portal].getByRole('menuitem', { name: '退出登录', exact: true }).click()
      await expect(pages[portal]).toHaveURL(url => url.pathname === portals[portal].login)
      await expect(pages[portal].getByRole('heading', { name: portals[portal].loginTitle, exact: true })).toBeVisible()
      expect(await sessionToken(page, portal)).toBe('')
      expect(await sessionToken(page, other)).toBe(portals[other].access)
      await expect(pages[other].getByRole('heading', { name: portals[other].title, exact: true })).toBeVisible()
      await logIn(pages[portal], portal)

      const refreshes: string[] = []
      await pages[other].route('**/api/v1/auth/me', route => route.fulfill({ status: 401, json: { code: 'TOKEN_EXPIRED' } }))
      await pages[other].route('**/api/v1/auth/refresh', route => {
        refreshes.push((route.request().postDataJSON() as { refreshToken: string }).refreshToken)
        return route.fulfill({ status: 401, json: { code: 'INVALID_REFRESH' } })
      })
      await pages[other].reload()
      await expect(pages[other]).toHaveURL(url => url.pathname === portals[other].login)
      await expect(pages[other].getByRole('heading', { name: portals[other].loginTitle, exact: true })).toBeVisible()
      expect(refreshes).toEqual([portals[other].refresh])
      expect(await sessionToken(page, other)).toBe('')
      expect(await sessionToken(page, portal)).toBe(portals[portal].access)
      await expect(pages[portal].getByRole('heading', { name: portals[portal].title, exact: true })).toBeVisible()
      await openAccount(pages[portal], portal)
    } finally {
      await adminPage.close()
    }
  })
}

test('client and admin renew concurrently with their own refresh tokens', async ({ page, context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
  })
  const adminPage = await context.newPage()
  const pages = { client: page, admin: adminPage }
  let releaseRefresh: () => void = () => undefined
  const heldRefresh = new Promise<void>(resolve => { releaseRefresh = resolve })
  const refreshes: string[] = []
  try {
    for (const portal of ['client', 'admin'] as const) {
      const target = pages[portal]
      await preparePortalPage(target)
      await target.goto(portals[portal].path)
      await logIn(target, portal)
      await target.route('**/api/v1/auth/me', route => {
        return route.request().headers().authorization === `Bearer ${portals[portal].access}-renewed`
          ? route.fulfill({ json: portals[portal].user })
          : route.fulfill({ status: 401, json: { code: 'TOKEN_EXPIRED' } })
      })
      await target.route('**/api/v1/auth/refresh', async route => {
        refreshes.push((route.request().postDataJSON() as { refreshToken: string }).refreshToken)
        await heldRefresh
        return route.fulfill({ json: { token: {
          accessToken: `${portals[portal].access}-renewed`, refreshToken: `${portals[portal].refresh}-renewed`,
        } } })
      })
    }
    await Promise.all([page.reload(), adminPage.reload()])
    await expect.poll(() => [...refreshes].sort()).toEqual([portals.admin.refresh, portals.client.refresh])
    releaseRefresh()
    for (const portal of ['client', 'admin'] as const) {
      await expect(pages[portal].getByRole('heading', { name: portals[portal].title, exact: true })).toBeVisible()
      expect(await sessionToken(page, portal)).toBe(`${portals[portal].access}-renewed`)
    }
    expect(refreshes).toHaveLength(2)
  } finally {
    releaseRefresh()
    await adminPage.close()
  }
})

test('legacy shared credentials do not authenticate either portal', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.addInitScript(() => {
    localStorage.setItem('s2v_auth_session', JSON.stringify({ id: 'old-shared-session', accessToken: 'old-shared-access', refreshToken: 'old-shared-refresh', reason: 'authenticated' }))
    localStorage.setItem('s2v_access_token', 'old-shared-access')
    localStorage.setItem('s2v_refresh_token', 'old-shared-refresh')
  })
  const authenticatedRequests: string[] = []
  page.on('request', request => {
    if (/\/api\/v1\/auth\/(me|refresh)$/.test(new URL(request.url()).pathname)) authenticatedRequests.push(request.url())
  })
  for (const portal of ['client', 'admin'] as const) {
    await page.goto(portals[portal].path)
    await expect(page).toHaveURL(url => url.pathname === portals[portal].login)
    await expect(page.getByRole('heading', { name: portals[portal].loginTitle, exact: true })).toBeVisible()
    expect(await sessionToken(page, portal)).toBe('')
  }
  expect(authenticatedRequests).toEqual([])
  expect(await page.evaluate(() => localStorage.getItem('s2v_access_token'))).toBe('old-shared-access')
})

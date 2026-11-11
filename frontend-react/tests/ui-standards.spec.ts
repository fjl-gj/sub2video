import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

const mobile = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

async function bounds(control: Locator) {
  await expect(control).toBeVisible()
  const box = await control.boundingBox()
  if (!box) throw new Error('The visible control has no measurable bounds')
  return box
}

async function expectControlRow(controls: Locator[], height: number) {
  const boxes = await Promise.all(controls.map(bounds))
  for (const box of boxes) {
    expect(box.height).toBeCloseTo(height, 1)
    expect(box.y + box.height / 2).toBeCloseTo(boxes[0].y + boxes[0].height / 2, 0)
  }
}

async function expectDocumentContained(page: Page) {
  const dimensions = await page.evaluate(() => ({
    height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    width: document.documentElement.scrollWidth,
    viewportHeight: innerHeight,
    viewportWidth: innerWidth,
    top: scrollY,
  }))
  expect(dimensions.height).toBeLessThanOrEqual(dimensions.viewportHeight + 1)
  expect(dimensions.width).toBeLessThanOrEqual(dimensions.viewportWidth + 1)
  expect(dimensions.top).toBe(0)
}

async function closeMobileNavigation(page: Page) {
  await page.getByRole('link', { name: '钱包', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true, includeHidden: true })).toHaveCount(0)
}

async function expectMobileNavigationSettled(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Sidebar', exact: true })
  await expect.poll(() => dialog.evaluate(element => element.getBoundingClientRect().x)).toBe(0)
  const box = await bounds(dialog)
  expect(box.x).toBe(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height)
}

async function expectReachable(control: Locator) {
  await control.scrollIntoViewIfNeeded()
  const box = await bounds(control)
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(await control.evaluate(element => {
    const box = element.getBoundingClientRect()
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return box.right <= innerWidth && box.bottom <= innerHeight && !!top && (element === top || element.contains(top))
  })).toBe(true)
}

function sampleColors(element: Element) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Color sampling is unavailable')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, 1, 1)
  const ancestors: Element[] = []
  for (let current: Element | null = element; current; current = current.parentElement) ancestors.unshift(current)
  for (const current of ancestors) {
    context.fillStyle = getComputedStyle(current).backgroundColor
    context.fillRect(0, 0, 1, 1)
  }
  const background = [...context.getImageData(0, 0, 1, 1).data]
  context.clearRect(0, 0, 1, 1)
  context.fillStyle = getComputedStyle(element).color
  context.fillRect(0, 0, 1, 1)
  return { background, foreground: [...context.getImageData(0, 0, 1, 1).data] }
}

const brightness = (color: number[]) => (color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722) / 255

async function walletColors(page: Page) {
  const card = await page.locator('.wallet-redeem').evaluate(sampleColors)
  const input = await page.getByLabel('兑换码', { exact: true }).evaluate(sampleColors)
  if (mobile(page)) await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  const sidebar = await page.locator('[data-sidebar="sidebar"]').evaluate(sampleColors)
  if (mobile(page)) await closeMobileNavigation(page)
  return { sidebar, card, input }
}

test('wallet, asset and management search controls share their row dimensions', async ({ page, browser }) => {
  await mockApi(page)
  const height = mobile(page) ? 44 : 40
  await page.goto('/app/wallet')
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('body')).toHaveCSS('font-size', '14px')
  await expect(page.locator('body')).toHaveCSS('line-height', '21px')
  await expectControlRow([
    page.getByLabel('兑换码', { exact: true }), page.getByRole('button', { name: '确认兑换', exact: true }),
  ], height)
  expect((await bounds(page.getByRole('button', { name: '下一页', exact: true }))).height).toBe(mobile(page) ? 44 : 32)

  await page.goto('/app/assets')
  await expect(page.getByRole('button', { name: '打开文件夹 资产', exact: true })).toBeVisible()
  const project = page.getByRole('combobox', { name: '选择项目', exact: true })
  const search = page.getByRole('textbox', { name: '搜索当前项目全部文件', exact: true })
  const type = page.getByRole('combobox', { name: '文件类型', exact: true })
  if (mobile(page)) {
    await expectControlRow([project, type], height)
    await expectControlRow([search], height)
  } else await expectControlRow([project, search, type], height)

  // A separate context preserves the independent management-login contract.
  const admin = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: page.viewportSize(), reducedMotion: 'reduce', locale: 'zh-CN' })
  try {
    const management = await admin.newPage()
    await mockApi(management, { portal: 'admin' })
    await management.goto('/admin/tasks')
    await expect(management.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
    const input = management.getByRole('textbox', { name: '搜索任务', exact: true })
    const submit = management.getByRole('button', { name: '搜索任务', exact: true })
    const status = management.getByRole('combobox', { name: '任务状态', exact: true })
    const refresh = management.getByRole('button', { name: '刷新', exact: true })
    if (mobile(page)) {
      await expectControlRow([input, submit], height)
      await expectControlRow([status, refresh], height)
    } else await expectControlRow([input, submit, status, refresh], height)
  } finally {
    await admin.close()
  }
})

test('short workspaces scroll the ledger to its final row and pagination without moving the header', async ({ page }) => {
  await mockApi(page)
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 560 })
  await page.route('**/api/v1/client/wallet/transactions?*', route => {
    const number = Number(new URL(route.request().url()).searchParams.get('page') || 1)
    const ids = number === 1 ? Array.from({ length: 10 }, (_, index) => index + 1) : [11]
    return route.fulfill({ json: {
      items: ids.map(id => ({ id: `txn_ui_${id}`, type: `流水 ${id}`, desc: `规范验收流水 ${id}`, amount: -1, time: '11-11 12:00' })),
      total: 11, page: number, pageSize: 10,
    } })
  })
  await page.goto('/app/wallet')
  await expect(page.getByText('流水 10', { exact: true })).toBeVisible()
  const header = page.locator('.workspace-header')
  const original = await bounds(header)
  expect(original.height).toBe(56)
  const scroll = page.locator('.workspace-scroll')
  await expect(scroll).toHaveCount(1)
  expect(await scroll.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
  await expectDocumentContained(page)
  await scroll.hover()
  await page.mouse.wheel(0, 10000)
  await expect.poll(() => scroll.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThanOrEqual(1)
  const next = page.getByRole('button', { name: '下一页', exact: true })
  await expectReachable(next)
  await expectReachable(page.getByText('流水 10', { exact: true }))
  await next.click()
  await expect(page.getByText('流水 11', { exact: true })).toBeVisible()
  await expect(next).toBeDisabled()
  await expectReachable(page.getByText('流水 11', { exact: true }))
  const current = await bounds(header)
  expect(current.y).toBe(original.y)
  expect(current.height).toBe(original.height)
  await expectDocumentContained(page)
  if (mobile(page)) {
    await page.setViewportSize({ width: 320, height: 568 })
    const layout = await header.evaluate(element => {
      const header = element.getBoundingClientRect()
      const visible = (node: Element) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
      const controls = [...element.querySelectorAll('button, a, .workspace-context')].filter(visible)
      const noOverlap = (nodes: Element[]) => {
        const boxes = nodes.map(node => node.getBoundingClientRect())
        return boxes.every((box, index) => boxes.slice(index + 1).every(other =>
          Math.min(box.right, other.right) - Math.max(box.left, other.left) <= 0.5 ||
          Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) <= 0.5))
      }
      const context = element.querySelector('.workspace-context')
      let singleLine = true
      if (context && visible(context)) {
        const range = document.createRange()
        range.selectNodeContents(context)
        const box = context.getBoundingClientRect()
        singleLine = [...range.getClientRects()].every(rect => rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1) && box.height <= parseFloat(getComputedStyle(context).lineHeight) + 1
      }
      return {
        height: header.height,
        groupsSeparate: noOverlap([...element.children].filter(visible)),
        controlsSeparate: noOverlap(controls),
        contained: controls.every(node => {
          const box = node.getBoundingClientRect()
          return box.left >= header.left && box.right <= header.right && box.top >= header.top && box.bottom <= header.bottom
        }),
        singleLine,
      }
    })
    expect(layout).toEqual({ height: 56, groupsSeparate: true, controlsSeparate: true, contained: true, singleLine: true })
    expect(await scroll.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await expectDocumentContained(page)
  }
})

test('empty task and asset views do not manufacture a second vertical scrollbar', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/v1/client/tasks?*', route => route.fulfill({ json: {
    items: [], total: 0, page: 1, pageSize: 10, counts: { 全部: 0 },
  } }))
  await page.route('**/api/v1/client/projects/*/nodes*', route => route.fulfill({ json: { path: [], folders: [], items: [] } }))
  for (const [path, title] of [
    ['/app/tasks', '暂无任务'], ['/app/assets', '这个文件夹还空着'],
  ] as const) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const scroll = page.locator('.workspace-scroll')
    expect(await scroll.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1)
    expect(await page.locator('#main-content').evaluate(element => [...element.querySelectorAll('*')].filter(child => {
      const style = getComputedStyle(child)
      return ['auto', 'scroll'].includes(style.overflowY) && child.scrollHeight > child.clientHeight + 1
    }).length)).toBe(0)
    await expectDocumentContained(page)
  }
})

test('visual compact desktop navigation and mobile sheet keep icons reachable', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/wallet')
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  const links = page.locator('[data-sidebar="content"] a')
  await expect(links).toHaveCount(4)
  const sidebar = page.locator('[data-sidebar="sidebar"]')
  const rail = page.locator('[data-slot="sidebar"]')
  if (mobile(page)) {
    await expectMobileNavigationSettled(page)
    await page.getByRole('button', { name: '林默', exact: true }).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu', { includeHidden: true })).toHaveCount(0)
    await expect(page.getByRole('tooltip', { includeHidden: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true, includeHidden: true })).toHaveCount(0)
    await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
    await expectMobileNavigationSettled(page)
  } else {
    await expect.poll(async () => (await bounds(rail)).width).toBe(64)
    await page.getByRole('link', { name: '资产', exact: true }).hover()
    await expect(page.getByRole('tooltip', { name: '资产', exact: true })).toBeVisible()
  }
  const geometry = await sidebar.evaluate(element => {
    const rect = (node: Element) => {
      const box = node.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height }
    }
    return {
      inner: rect(element),
      links: [...element.querySelectorAll('[data-sidebar="content"] a')].map(link => {
        const icon = link.querySelector('svg')
        return { box: rect(link), icon: icon ? rect(icon) : null }
      }),
    }
  })
  expect(geometry.links).toHaveLength(4)
  for (const { box, icon } of geometry.links) {
    const inner = geometry.inner
    expect(box.height).toBe(mobile(page) ? 44 : 40)
    if (!mobile(page)) expect(box.width).toBe(40)
    expect(box.x).toBeGreaterThanOrEqual(inner.x)
    expect(box.x + box.width).toBeLessThanOrEqual(inner.x + inner.width)
    expect(box.y).toBeGreaterThanOrEqual(inner.y)
    expect(box.y + box.height).toBeLessThanOrEqual(inner.y + inner.height)
    if (!icon) throw new Error('A navigation item is missing its icon')
    expect(icon.width).toBeGreaterThan(0)
    expect(icon.height).toBeGreaterThan(0)
    expect(icon.x).toBeGreaterThanOrEqual(box.x)
    expect(icon.x + icon.width).toBeLessThanOrEqual(box.x + box.width)
    expect(icon.y).toBeGreaterThanOrEqual(box.y)
    expect(icon.y + icon.height).toBeLessThanOrEqual(box.y + box.height)
  }
  await page.getByRole('link', { name: '资产', exact: true }).click()
  if (mobile(page)) await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '资产', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '打开文件夹 资产', exact: true })).toBeVisible()
  if (mobile(page)) {
    await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
    await expectMobileNavigationSettled(page)
  } else {
    expect((await bounds(rail)).width).toBe(64)
    await page.mouse.move(page.viewportSize()!.width - 10, 10)
    await expect(page.getByRole('tooltip', { includeHidden: true })).toHaveCount(0)
  }
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('workspace-navigation.png', { animations: 'disabled' })
})

test('visual dark workspace changes real surfaces and persists both theme choices', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/wallet')
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  const light = await walletColors(page)
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  await page.getByRole('button', { name: '切换深色模式', exact: true }).click()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  // The input's color transition finishes after the root color-scheme changes.
  // Sample settled surfaces rather than an intermediate transition frame.
  await page.locator('.workspace-scroll').evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true })
      .filter(animation => animation instanceof CSSTransition)
      .map(animation => animation.finished.catch(() => undefined)))
  })
  const dark = await walletColors(page)
  for (const surface of ['sidebar', 'card', 'input'] as const) {
    expect(brightness(light[surface].background)).toBeGreaterThan(0.65)
    expect(brightness(dark[surface].background)).toBeLessThan(0.45)
    expect(brightness(dark[surface].foreground) - brightness(dark[surface].background)).toBeGreaterThan(0.4)
    expect(dark[surface].background).not.toEqual(light[surface].background)
  }
  await page.reload()
  await expect(page.getByRole('button', { name: '切换浅色模式', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  await page.getByRole('button', { name: '切换浅色模式', exact: true }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: '切换深色模式', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  await page.getByRole('button', { name: '切换深色模式', exact: true }).click()
  await page.goto('/app/create')
  await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible()
  expect(brightness((await page.locator('.creation-composer').evaluate(sampleColors)).background)).toBeLessThan(0.45)
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('workspace-dark.png', { animations: 'disabled' })
})

test('authentication media covers the desktop viewport while the form stays unobstructed', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  const mediaRequests: string[] = []
  page.on('request', request => { if (request.resourceType() === 'media') mediaRequests.push(request.url()) })
  await page.goto('/auth/login')
  await expect(page.getByRole('heading', { name: '登录', exact: true })).toBeVisible()
  const viewport = page.viewportSize()!
  const showcase = page.getByRole('complementary', { name: '创作影像展示', includeHidden: true })
  const form = page.locator('.auth-form')
  if (viewport.width >= 1024) {
    const artwork = showcase.locator('img')
    await expect(artwork).toHaveCount(1)
    await artwork.evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())))
    for (const surface of [showcase, artwork.first()]) {
      const box = await bounds(surface)
      expect(box.x).toBe(0)
      expect(box.y).toBe(0)
      expect(box.width).toBe(viewport.width)
      expect(box.height).toBe(viewport.height)
    }
    const card = await bounds(form)
    expect(card.x).toBeGreaterThan(viewport.width / 2)
    expect(card.x + card.width).toBeLessThanOrEqual(viewport.width)
    expect(card.y + card.height).toBeLessThanOrEqual(viewport.height)
    expect(await form.evaluate(element => {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')!
      context.fillStyle = getComputedStyle(element).backgroundColor
      context.fillRect(0, 0, 1, 1)
      return context.getImageData(0, 0, 1, 1).data[3]
    })).toBe(255)
  } else {
    await expect(showcase).toBeHidden()
    await expect(showcase.locator('img, video')).toHaveCount(0)
    expect(mediaRequests).toEqual([])
  }
  await expect(showcase.locator('button, [role="button"], img[src*="/showcase/"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /品牌视频/ })).toHaveCount(0)
  await expectReachable(page.getByLabel('邮箱', { exact: true }))
  await expectReachable(page.getByLabel('密码', { exact: true }))
  const login = page.getByRole('button', { name: '登录', exact: true })
  await expect(login).toBeDisabled()
  await page.getByRole('checkbox').check()
  await expect(login).toBeEnabled()
  await expectReachable(login)
})

test('registration at 320 by 568 scrolls every field and submit into reach', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.setViewportSize({ width: 320, height: 568 })
  await page.route('**/api/v1/settings/public', route => route.fulfill({ json: {
    registrationEnabled: true, emailVerifyEnabled: true, passwordResetEnabled: false,
  } }))
  const submissions: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/auth/register') submissions.push(request.url())
  })
  await page.goto('/auth/register')
  await expect(page.getByRole('heading', { name: '注册', exact: true })).toBeVisible()
  for (const [label, value] of [
    ['昵称', '短屏创作者'], ['邮箱', 'short-screen@example.test'], ['密码', 'Fixture123!'], ['邮箱验证码', '123456'],
  ] as const) {
    const field = page.getByLabel(label, { exact: true })
    await expectReachable(field)
    await field.fill(value)
  }
  await page.getByRole('checkbox').check()
  const submit = page.getByRole('button', { name: '注册并进入', exact: true })
  await expect(submit).toBeEnabled()
  await expectReachable(submit)
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.getByLabel('邮箱', { exact: true })).toHaveValue('short-screen@example.test')
  expect(submissions).toEqual([])
})

import { expect, test, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

async function storedPrompt(page: Page) {
  return page.evaluate(userId => new Promise<string | undefined>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('drafts', 'readonly').objectStore('drafts').get(userId)
      read.onsuccess = () => { db.close(); resolve(read.result?.draft?.prompt) }
      read.onerror = () => { db.close(); reject(read.error) }
    }
  }), fixtureUser.id)
}

async function prepare(page: Page) {
  await mockApi(page)
  await page.goto('/app/create')
  const input = page.getByLabel('画面描述', { exact: true })
  await expect(input).toBeEditable()
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toBeEnabled()
  await input.fill('已保存的初始草稿')
  await expect.poll(() => storedPrompt(page)).toBe('已保存的初始草稿')
  await page.evaluate(() => {
    Reflect.set(window, 'draftNavigationOrigin', performance.timeOrigin)
    Reflect.set(window, 'draftNavigationShell', document.querySelector('.workspace-shell'))
  })
  return input
}

// A real read/write transaction owns the draft store until release. Application
// saves queue behind its IndexedDB lock instead of racing the 250ms autosave.
async function holdDraftStore(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('sub2video-react-drafts', 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('drafts', 'readwrite')
      const store = transaction.objectStore('drafts')
      let released = false
      let complete!: () => void
      let fail!: (reason: unknown) => void
      const finished = new Promise<void>((resolve, reject) => { complete = resolve; fail = reject })
      const original = IDBDatabase.prototype.transaction
      let pendingWrite: (() => void) | null = null
      const gate = {
        attempts: 0,
        release: () => { released = true; return finished },
        replace: (key: string, value: unknown) => new Promise<void>((resolve, reject) => {
          pendingWrite = () => {
            const write = store.put(value, key)
            write.onsuccess = () => resolve()
            write.onerror = () => reject(write.error)
          }
        }),
      }
      IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
        if (this.name === 'sub2video-react-drafts' && args[1] === 'readwrite') gate.attempts += 1
        return original.apply(this, args)
      }
      transaction.oncomplete = () => { IDBDatabase.prototype.transaction = original; db.close(); complete() }
      transaction.onabort = () => { IDBDatabase.prototype.transaction = original; db.close(); fail(transaction.error) }
      const keepAlive = () => {
        const read = store.get('__navigation-lock__')
        read.onsuccess = () => {
          const write = pendingWrite
          pendingWrite = null
          write?.()
          if (!released) keepAlive()
        }
      }
      keepAlive()
      Reflect.set(window, 'draftNavigationGate', gate)
      resolve()
    }
  }))
}

async function releaseDraftStore(page: Page) {
  await page.evaluate(() => (Reflect.get(window, 'draftNavigationGate') as { release?: () => Promise<void> } | undefined)?.release?.())
}

async function attemptedSave(page: Page) {
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, 'draftNavigationGate') as { attempts: number }).attempts)).toBeGreaterThan(0)
}

async function openNavigation(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) < 768) await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  return page.locator('[data-sidebar="content"]')
}

async function unchangedDocument(page: Page) {
  expect(await page.evaluate(() => performance.timeOrigin === Reflect.get(window, 'draftNavigationOrigin'))).toBe(true)
  expect(await page.evaluate(() => document.querySelector('.workspace-shell') === Reflect.get(window, 'draftNavigationShell'))).toBe(true)
}

test('a dirty draft waits for IndexedDB and then changes menu without reloading its document or shell', async ({ page }) => {
  const documents: string[] = []
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url()) })
  const input = await prepare(page)
  await holdDraftStore(page)
  try {
    await input.fill('点击菜单前尚未保存的镜头')
    await (await openNavigation(page)).getByRole('link', { name: '任务', exact: true }).click()
    await attemptedSave(page)
    await expect(page).toHaveURL(url => url.pathname === '/app/create')
    await unchangedDocument(page)
    await releaseDraftStore(page)
    await expect(page.getByRole('heading', { name: '任务', exact: true })).toBeVisible()
    await unchangedDocument(page)
    expect(documents).toHaveLength(1)
    expect(await storedPrompt(page)).toBe('点击菜单前尚未保存的镜头')
    await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).not.toBeVisible()
  } finally { await releaseDraftStore(page) }
})

test('the last menu target wins and edits made during a pending save are persisted before leaving', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const input = await prepare(page)
  await holdDraftStore(page)
  try {
    const navigation = await openNavigation(page)
    await input.fill('首次点击的内容')
    await navigation.getByRole('link', { name: '任务', exact: true }).click()
    await attemptedSave(page)
    await input.fill('保存期间继续编辑的最终内容')
    await navigation.getByRole('link', { name: '钱包', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === '/app/create')
    await releaseDraftStore(page)
    await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
    await unchangedDocument(page)
    expect(await storedPrompt(page)).toBe('保存期间继续编辑的最终内容')
  } finally { await releaseDraftStore(page) }
})

test('editing during a pending save preserves the original menu target across callback rerenders', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const input = await prepare(page)
  await holdDraftStore(page)
  try {
    await input.fill('导航开始时的内容')
    await (await openNavigation(page)).getByRole('link', { name: '任务', exact: true }).click()
    await attemptedSave(page)
    await input.fill('保存期间编辑且不再次点击菜单的内容')
    await releaseDraftStore(page)
    await expect(page.getByRole('heading', { name: '任务', exact: true })).toBeVisible()
    await unchangedDocument(page)
    expect(await storedPrompt(page)).toBe('保存期间编辑且不再次点击菜单的内容')
  } finally { await releaseDraftStore(page) }
})

test('a dirty active-menu click saves and closes the phone drawer without changing the URL', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'This verifies the phone navigation drawer')
  const input = await prepare(page)
  await holdDraftStore(page)
  try {
    await input.fill('点击当前创作菜单也要保留的内容')
    await (await openNavigation(page)).getByRole('link', { name: '创作', exact: true }).click()
    await attemptedSave(page)
    await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toBeVisible()
    await releaseDraftStore(page)
    await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).not.toBeVisible()
    await expect(page).toHaveURL(url => url.pathname === '/app/create')
    await unchangedDocument(page)
    expect(await storedPrompt(page)).toBe('点击当前创作菜单也要保留的内容')
  } finally { await releaseDraftStore(page) }
})

test('an initial late route resolution keeps a newly opened phone drawer open until the next navigation', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'This verifies a phone drawer opened during initial lazy loading')
  await mockApi(page)
  let requested = false
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/assets\/library-[^/]+\.js(?:\?.*)?$/, async route => {
    requested = true
    await ready
    await route.continue()
  })
  try {
    await page.goto('/app/assets', { waitUntil: 'domcontentloaded' })
    await expect.poll(() => requested).toBe(true)
    await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
    const drawer = page.getByRole('dialog', { name: 'Sidebar', exact: true })
    await expect(drawer).toBeVisible()
    await page.evaluate(() => {
      Reflect.set(window, 'draftNavigationOrigin', performance.timeOrigin)
      Reflect.set(window, 'draftNavigationShell', document.querySelector('.workspace-shell'))
    })
    release()
    await expect(page.getByRole('heading', { name: '资产', exact: true, includeHidden: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '打开文件夹 资产', exact: true, includeHidden: true })).toBeVisible()
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(drawer).toBeVisible()
    await drawer.getByRole('link', { name: '钱包', exact: true }).click()
    await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
    await expect(drawer).not.toBeVisible()
    await unchangedDocument(page)
  } finally { release() }
})

test('asset background same-href synchronization cannot close a reopened phone drawer', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'This verifies the phone drawer after asset URL synchronization')
  await mockApi(page)
  await page.addInitScript(() => {
    let writes = 0
    Reflect.set(window, 'assetSameHrefWrites', writes)
    const original = window.history.replaceState
    window.history.replaceState = function (...args: Parameters<History['replaceState']>) {
      const from = window.location.href
      const to = new URL(args[2] == null ? from : String(args[2]), from).href
      if (window.location.pathname === '/app/assets' && from === to) Reflect.set(window, 'assetSameHrefWrites', ++writes)
      return original.apply(this, args)
    }
  })
  await page.goto('/app/wallet')
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  await page.evaluate(() => {
    Reflect.set(window, 'draftNavigationOrigin', performance.timeOrigin)
    Reflect.set(window, 'draftNavigationShell', document.querySelector('.workspace-shell'))
  })
  await (await openNavigation(page)).getByRole('link', { name: '资产', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true, includeHidden: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '资产', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '打开文件夹 资产', exact: true })).toBeVisible()
  // Observe the real debounced mount-time write before reopening; do not rely on
  // a fixed delay or mistake page rendering for the end of history activity.
  await expect.poll(() => page.evaluate(() => Number(Reflect.get(window, 'assetSameHrefWrites')))).toBeGreaterThan(0)
  await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: 'Sidebar', exact: true })
  await expect(drawer).toBeVisible()
  const evidence = await page.evaluate(async () => {
    const before = window.location.href
    window.history.replaceState(window.history.state, '', before)
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    return { before, after: window.location.href }
  })
  expect(evidence.after).toBe(evidence.before)
  await expect(drawer).toBeVisible()
  await unchangedDocument(page)
  await drawer.getByRole('link', { name: '钱包', exact: true }).click()
  await expect(page.getByRole('heading', { name: '钱包', exact: true })).toBeVisible()
  await expect(drawer).not.toBeVisible()
})

test('a failed draft save stays on the editor and an explicit retry can navigate after recovery', async ({ page }) => {
  const input = await prepare(page)
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction
    Reflect.set(window, 'restoreDraftWrites', () => { IDBDatabase.prototype.transaction = original })
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      if (this.name === 'sub2video-react-drafts' && args[1] === 'readwrite') throw new DOMException('测试草稿写入失败', 'QuotaExceededError')
      return original.apply(this, args)
    }
  })
  try {
    await input.fill('保存失败也要保留的本地内容')
    await (await openNavigation(page)).getByRole('link', { name: '任务', exact: true }).click()
    if ((page.viewportSize()?.width ?? 1440) < 768) await page.keyboard.press('Escape')
    await expect(page.getByRole('alert')).toContainText('测试草稿写入失败')
    await expect(page).toHaveURL(url => url.pathname === '/app/create')
    await expect(input).toHaveValue('保存失败也要保留的本地内容')
    await unchangedDocument(page)
    await page.evaluate(() => (Reflect.get(window, 'restoreDraftWrites') as () => void)())
    await (await openNavigation(page)).getByRole('link', { name: '任务', exact: true }).click()
    await expect(page.getByRole('heading', { name: '任务', exact: true })).toBeVisible()
    await unchangedDocument(page)
    expect(await storedPrompt(page)).toBe('保存失败也要保留的本地内容')
  } finally {
    await page.evaluate(() => (Reflect.get(window, 'restoreDraftWrites') as (() => void) | undefined)?.())
  }
})

test('a conflicting revision blocks navigation without discarding the local prompt', async ({ page }) => {
  const input = await prepare(page)
  await holdDraftStore(page)
  try {
    await input.fill('本地尚未保存的冲突内容')
    await (await openNavigation(page)).getByRole('link', { name: '任务', exact: true }).click()
    await attemptedSave(page)
    await page.evaluate(async userId => {
      const gate = Reflect.get(window, 'draftNavigationGate') as { replace: (key: string, value: unknown) => Promise<void> }
      await gate.replace(userId, { revision: 'other-tab-revision', draft: { prompt: '另一个页面的草稿' } })
    }, fixtureUser.id)
    await releaseDraftStore(page)
    if ((page.viewportSize()?.width ?? 1440) < 768) await page.keyboard.press('Escape')
    await expect(page.getByRole('alert')).toContainText('草稿已在其他页面更新')
    await expect(page).toHaveURL(url => url.pathname === '/app/create')
    await expect(input).toHaveValue('本地尚未保存的冲突内容')
    await unchangedDocument(page)
    expect(await storedPrompt(page)).toBe('另一个页面的草稿')
  } finally { await releaseDraftStore(page) }
})

test('dirty draft interception preserves modifier, target, download, external and hash link behavior', async ({ page }) => {
  const input = await prepare(page)
  await holdDraftStore(page)
  try {
    await input.fill('链接语义检查')
    const intercepted = await page.evaluate(() => {
      const cases = [
        { href: '/app/tasks', init: { ctrlKey: true } },
        { href: '/app/tasks', init: { metaKey: true } },
        { href: '/app/tasks', init: { shiftKey: true } },
        { href: '/app/tasks', init: { altKey: true } },
        { href: '/app/tasks', init: { button: 1 } },
        { href: '/app/tasks', attributes: { target: '_blank' } },
        { href: '/app/tasks', attributes: { target: '_top' } },
        { href: '/app/tasks', attributes: { target: 'named-frame' } },
        { href: '/assets/fixture.png', attributes: { download: 'fixture.png' } },
        { href: 'https://example.test/elsewhere' },
        { href: '#draft-anchor' },
      ]
      return cases.map(item => {
        const anchor = document.createElement('a')
        anchor.href = item.href
        for (const [key, value] of Object.entries(item.attributes || {})) anchor.setAttribute(key, value)
        let prevented = false
        anchor.addEventListener('click', event => { prevented = event.defaultPrevented; event.preventDefault() })
        document.body.append(anchor)
        anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...item.init }))
        anchor.remove()
        return prevented
      })
    })
    expect(intercepted).toEqual(Array(11).fill(false))
    await unchangedDocument(page)
  } finally { await releaseDraftStore(page) }
})

test('cross-portal navigation flushes first and still starts a separate document and login context', async ({ page }) => {
  const input = await prepare(page)
  await holdDraftStore(page)
  try {
    await input.fill('跨端之前应保留的草稿')
    await page.evaluate(() => {
      const anchor = document.createElement('a')
      anchor.href = '/admin/suppliers'
      anchor.textContent = '跨端验收入口'
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
    })
    await attemptedSave(page)
    await expect(page).toHaveURL(url => url.pathname === '/app/create')
    await releaseDraftStore(page)
    await expect(page.getByRole('heading', { name: '管理端登录', exact: true })).toBeVisible()
    expect(await page.evaluate(() => performance.timeOrigin === Reflect.get(window, 'draftNavigationOrigin'))).toBe(false)
    expect(await storedPrompt(page)).toBe('跨端之前应保留的草稿')
    expect(await page.evaluate(() => localStorage.getItem('s2v_admin_access_token'))).toBeNull()
  } finally { await releaseDraftStore(page) }
})

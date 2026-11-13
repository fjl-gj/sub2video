import { expect, test, type Locator, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'

const longPrompt = [
  'subject_definitions:',
  '<Subject 1> 是 <Picture 1> 中的青年，保留 @图片1 的服装与造型。',
  '文本原样："镜头" & <角色>，不解释为 HTML。',
  'long_token_' + 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(12),
  ...Array.from({ length: 48 }, (_, index) => `分镜 ${String(index + 1).padStart(2, '0')}：镜头缓缓向前推进，主体沿走廊走向光源，保持人物、空间和光线的连续性。`),
  'PROMPT_END_完整文本的最后一行',
].join('\n')
const workspace = (page: Page) => page.getByRole('region', { name: '页面内容', exact: true, includeHidden: true })
const previewRegion = (page: Page) => page.getByRole('region', { name: '画面描述预览', exact: true })
const expand = (page: Page) => page.getByRole('button', { name: '放大查看画面描述', exact: true })
const promptDialog = (page: Page) => page.getByRole('dialog', { name: '画面描述', exact: true })

function detail(prompt: string, kind: 'image' | 'video' = 'video', id = 'tsk_prompt') {
  return {
    ...fixtureTask, id, title: '长提示词查看', kind, status: '生成中', progress: 35,
    mode: kind === 'image' ? '图片创作' : '多图生成视频', prompt, aspectRatio: '16:9',
    generateAudio: true, deliveryStatus: 'not_ready', downloadUrl: '', executionWaiting: false,
    refundAmount: 0, failureReason: '', createdAt: '2026-11-13T02:00:00Z',
    imageParams: kind === 'image' ? { modelCode: 'gpt-image-2', size: '1536x1024', quality: 'low', count: 1 } : undefined,
  }
}

async function setup(page: Page, prompt = longPrompt, kind: 'image' | 'video' = 'video') {
  await mockApi(page)
  const state = { first: detail(prompt, kind), second: detail('第二条任务独立的画面描述', kind, 'tsk_prompt_next') }
  const writes: string[] = [], reads: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/v1/client/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + path)
  })
  await page.route(/\/api\/v1\/client\/tasks\/tsk_prompt(?:_next)?$/, route => {
    const next = new URL(route.request().url()).pathname.endsWith('tsk_prompt_next')
    reads.push(next ? 'next' : 'first')
    return route.fulfill({ json: next ? state.second : state.first })
  })
  await page.goto('/app/tasks/tsk_prompt')
  await expect(page.getByRole('heading', { name: '长提示词查看', exact: true })).toBeVisible()
  return { state, writes, reads }
}

async function geometry(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).toBeTruthy()
  return box!
}

async function expectContained(page: Page, dialog: Locator) {
  const bounds = await geometry(dialog), size = page.viewportSize()!
  expect(bounds.x).toBeGreaterThanOrEqual(8)
  expect(bounds.y).toBeGreaterThanOrEqual(8)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(size.width - 8)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(size.height - 8)
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth)).toBeLessThanOrEqual(1)
}

for (const kind of ['video', 'image'] as const) {
  test(`long ${kind} task prompts stay compact and expand only through the explicit action with isolated keyboard scrolling`, async ({ page }, info) => {
    if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
    const state = await setup(page, longPrompt, kind)
    const preview = previewRegion(page).locator('p')
    expect(await preview.textContent()).toBe(longPrompt)
    const dimensions = await preview.evaluate(element => ({ height: element.getBoundingClientRect().height, line: parseFloat(getComputedStyle(element).lineHeight), overflow: getComputedStyle(element).overflowY }))
    expect(dimensions.height).toBeLessThanOrEqual(dimensions.line * 6 + 1)
    expect(dimensions.overflow).toBe('hidden')
    await preview.click()
    await expect(promptDialog(page)).toHaveCount(0)
    await expand(page).scrollIntoViewIfNeeded()
    const originalScroll = await workspace(page).evaluate(element => element.scrollTop)
    await expand(page).focus()
    await page.keyboard.press('Enter')
    const dialog = promptDialog(page), body = dialog.getByRole('region', { name: '完整画面描述', exact: true })
    await expect(body).toBeFocused()
    expect(await body.textContent()).toBe(longPrompt)
    await expect(body.locator('img, input, textarea, [contenteditable="true"]')).toHaveCount(0)
    expect(await body.evaluate(element => getComputedStyle(element).whiteSpace)).toBe('pre-wrap')
    expect(await body.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
    expect(await body.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await expectContained(page, dialog)
    const heading = dialog.getByRole('heading', { name: '画面描述', exact: true }), close = dialog.getByRole('button', { name: 'Close', exact: true })
    const headingBefore = await geometry(heading), closeBefore = await geometry(close)
    await page.keyboard.press('End')
    await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    await expect.poll(() => body.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(1)
    const headingAfter = await geometry(heading), closeAfter = await geometry(close)
    expect(headingAfter.y).toBeCloseTo(headingBefore.y, 1)
    expect(closeAfter.y).toBeCloseTo(closeBefore.y, 1)
    expect(await workspace(page).evaluate(element => element.scrollTop)).toBeCloseTo(originalScroll, 1)
    await expect(close).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(expand(page)).toBeFocused()
    expect(await workspace(page).evaluate(element => element.scrollTop)).toBeCloseTo(originalScroll, 1)
    expect(state.writes).toEqual([])
  })
}

test('empty task prompts omit the section and short prompts remain readable without a scroll trap', async ({ page }) => {
  const state = await setup(page, '')
  await expect(previewRegion(page)).toHaveCount(0)
  await expect(expand(page)).toHaveCount(0)
  state.state.first.prompt = ' \n  '
  await page.getByRole('button', { name: '刷新状态', exact: true }).click()
  await expect.poll(() => state.reads.length).toBe(2)
  await expect(previewRegion(page)).toHaveCount(0)
  state.state.first.prompt = '清晨的海岸，镜头缓缓向前推进。'
  await page.getByRole('button', { name: '刷新状态', exact: true }).click()
  await expect(previewRegion(page)).toContainText(state.state.first.prompt)
  await previewRegion(page).locator('p').click()
  await expect(promptDialog(page)).toHaveCount(0)
  await expand(page).click()
  const dialog = promptDialog(page), body = dialog.getByRole('region', { name: '完整画面描述', exact: true })
  expect(await body.textContent()).toBe(state.state.first.prompt)
  expect(await body.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(expand(page)).toBeFocused()
  expect(state.writes).toEqual([])
})

test('background task polling preserves prompt scroll while a same-document task change closes the old prompt', async ({ page }) => {
  const state = await setup(page)
  await expand(page).click()
  const dialog = promptDialog(page), body = dialog.getByRole('region', { name: '完整画面描述', exact: true })
  await body.evaluate(element => { element.scrollTop = 320 })
  const originalScroll = await body.evaluate(element => element.scrollTop)
  const originalBody = await body.elementHandle()
  state.state.first.progress = 67
  await expect.poll(() => state.reads.length, { timeout: 8000 }).toBeGreaterThan(1)
  await expect(page.getByRole('progressbar', { name: '生成进度', exact: true, includeHidden: true })).toHaveAttribute('aria-valuenow', '67')
  expect(await body.evaluate((element, original) => element === original, originalBody)).toBe(true)
  expect(await body.evaluate(element => element.scrollTop)).toBeCloseTo(originalScroll, 1)
  await page.evaluate(() => {
    document.documentElement.dataset.taskPromptSameDocument = 'retained'
    history.pushState(history.state, '', '/app/tasks/tsk_prompt_next')
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  })
  await expect.poll(() => state.reads.includes('next')).toBe(true)
  await expect(dialog).toHaveCount(0)
  expect(await page.locator('html').getAttribute('data-task-prompt-same-document')).toBe('retained')
  await expect(previewRegion(page)).toContainText('第二条任务独立的画面描述')
  await expand(page).click()
  expect(await promptDialog(page).getByRole('region', { name: '完整画面描述', exact: true }).textContent()).toBe(state.state.second.prompt)
  expect(state.writes).toEqual([])
})

test('visual long task prompt stays bounded in its sidebar and readable in the expanded dialog', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('.task-detail-aside')).toHaveScreenshot('client-task-long-prompt-sidebar.png', { animations: 'disabled' })
  await expand(page).click()
  await expect(promptDialog(page)).toHaveScreenshot('client-task-long-prompt-dialog.png', { animations: 'disabled' })
})

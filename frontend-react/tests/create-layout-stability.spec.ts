import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

async function geometry(page: Page) {
  return page.evaluate(() => {
    const section = document.querySelector('.prompt-templates')!
    const recent = document.querySelector('.creation-recent')!
    const rail = document.querySelector('.prompt-template-grid')!
    const scroll = document.querySelector('.workspace-scroll')!
    const bounds = section.getBoundingClientRect()
    return {
      sectionY: bounds.y,
      sectionHeight: bounds.height,
      recentY: recent.getBoundingClientRect().y,
      railHeight: rail.getBoundingClientRect().height,
      outerScroll: scroll.scrollTop,
    }
  })
}

test('creation uses the content width and keeps templates beside recent tasks on desktop', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
  const viewport = page.viewportSize()!
  const composer = await page.locator('.creation-composer').boundingBox()
  const content = await page.locator('.creation-page').boundingBox()
  const templates = await page.locator('.prompt-templates').boundingBox()
  const recent = await page.locator('.creation-recent').boundingBox()
  expect(composer!.width).toBeCloseTo(content!.width, 0)
  expect(await page.locator('#prompt').evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(viewport.width >= 640 ? 192 : 160)
  if (viewport.width >= 1280) {
    expect(templates!.y).toBeCloseTo(recent!.y, 0)
    expect(templates!.x + templates!.width + 24).toBeCloseTo(recent!.x, 0)
    expect(templates!.width).toBeGreaterThan(recent!.width)
  } else {
    expect(recent!.y).toBeGreaterThanOrEqual(templates!.y + templates!.height)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('template filtering and rail navigation preserve section height and the outer scroll position', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  const filters = page.getByRole('group', { name: '模板分类', exact: true })
  await filters.scrollIntoViewIfNeeded()
  const baseline = await geometry(page)
  for (const category of ['商业', '风景', '人物', '转场', '全部']) {
    await filters.getByRole('button', { name: category, exact: true }).click()
    await expect(filters.getByRole('button', { name: category, exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.prompt-template-grid')).toHaveJSProperty('scrollLeft', 0)
    const after = await geometry(page)
    expect(after.sectionHeight).toBeCloseTo(baseline.sectionHeight, 0)
    expect(after.railHeight).toBeCloseTo(baseline.railHeight, 0)
    expect(after.outerScroll).toBeCloseTo(baseline.outerScroll, 0)
    expect(after.recentY).toBeCloseTo(baseline.recentY, 0)
  }
  const right = page.getByRole('button', { name: '向右滚动模板', exact: true })
  await right.scrollIntoViewIfNeeded()
  const beforeArrow = await geometry(page)
  await right.click()
  await expect.poll(() => page.locator('.prompt-template-grid').evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
  const afterArrow = await geometry(page)
  expect(afterArrow.outerScroll).toBeCloseTo(beforeArrow.outerScroll, 0)
  expect(afterArrow.sectionY).toBeCloseTo(beforeArrow.sectionY, 0)
  expect(afterArrow.sectionHeight).toBeCloseTo(beforeArrow.sectionHeight, 0)
})

test('template apply changes the draft and returns focus without scrolling the creation page', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toContainText('6 秒')
  const card = page.getByRole('button', { name: '查看模板 瓶身光影', exact: true })
  await card.scrollIntoViewIfNeeded()
  const baseline = await geometry(page)
  await card.click()
  await page.getByRole('dialog').getByRole('button', { name: '应用到草稿', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('#prompt')).toBeFocused()
  expect(await page.locator('#prompt').inputValue()).toContain('透明香水瓶')
  expect((await geometry(page)).outerScroll).toBeCloseTo(baseline.outerScroll, 0)
})

test('template category and rail buttons keep their bounds while the pointer is held down', async ({ page }) => {
  await mockApi(page)
  await page.goto('/app/create')
  await page.evaluate(() => document.fonts.ready)

  async function pressWithoutMovement(control: Locator, activate: boolean) {
    await expect(control).toBeEnabled()
    await control.scrollIntoViewIfNeeded()
    await control.hover()
    const before = await control.boundingBox()
    if (!before) throw new Error('The template control has no measurable bounds')
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
    await page.mouse.down()
    try {
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const pressed = await control.boundingBox()
      if (!pressed) throw new Error('The pressed template control has no measurable bounds')
      for (const dimension of ['x', 'y', 'width', 'height'] as const) {
        expect(pressed[dimension]).toBeCloseTo(before[dimension], 1)
      }
    } finally {
      if (!activate) await page.mouse.move(0, 0)
      await page.mouse.up()
    }
  }

  await pressWithoutMovement(page.getByRole('group', { name: '模板分类', exact: true }).getByRole('button', { name: '商业', exact: true }), false)
  await pressWithoutMovement(page.getByRole('button', { name: '向右滚动模板', exact: true }), true)
  await expect.poll(() => page.locator('.prompt-template-grid').evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
  await pressWithoutMovement(page.getByRole('button', { name: '向左滚动模板', exact: true }), true)
})

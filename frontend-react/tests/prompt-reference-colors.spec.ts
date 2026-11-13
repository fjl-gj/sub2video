import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const text = '以@图片1为主体，使用@图片10的场景，移除@已移除图片2。\n联系user@example.test，@林峰看向远方。'

async function openVideo(page: Page) {
  await mockApi(page)
  await page.goto('/app/create')
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toBeEnabled()
  await page.getByLabel('添加本地参考图', { exact: true }).setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png })
  await expect(page.getByRole('tab', { name: '多图参考', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('button', { name: '管理参考图片', exact: true })).toBeVisible()
  const input = page.getByLabel('画面描述', { exact: true })
  await expect(input).toBeEditable()
  return input
}

async function aligned(input: Locator) {
  return input.evaluate(element => {
    const textarea = element as HTMLTextAreaElement
    const mirror = textarea.parentElement!.querySelector('.prompt-textarea-mirror') as HTMLElement
    const content = mirror.querySelector('.prompt-textarea-text') as HTMLElement
    return { inputWidth: textarea.clientWidth, inputHeight: textarea.clientHeight, width: mirror.clientWidth, height: mirror.clientHeight, inputScroll: textarea.scrollTop, scroll: mirror.getBoundingClientRect().y - content.getBoundingClientRect().y, inputContent: textarea.scrollHeight, content: content.scrollHeight, font: getComputedStyle(textarea).font, mirrorFont: getComputedStyle(content).font }
  })
}

test('reference colors preserve original text, native inline edits and buffered cancel/apply', async ({ page }) => {
  const input = await openVideo(page)
  await input.fill(text)
  const mirror = page.locator('.prompt-textarea-mirror').first()
  await expect(mirror).toHaveAttribute('aria-hidden', 'true')
  await expect(mirror.locator('[data-reference-state="reference"]')).toHaveText('@图片1')
  await expect(mirror.locator('[data-reference-state="invalid"]')).toHaveText(['@图片10', '@已移除图片2'])
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await input.press('Control+End')
  await page.keyboard.insertText(' 中文补充')
  await expect(input).toHaveValue(text + ' 中文补充')
  await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑画面描述', exact: true })
  await expect(dialog.locator('[data-reference-state="reference"]')).toHaveText('@图片1')
  await dialog.getByRole('textbox').fill('@图片1的新描述')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(input).toHaveValue(text + ' 中文补充')
  await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
  await dialog.getByRole('textbox').fill('@图片1的新描述')
  await dialog.getByRole('button', { name: '应用提示词', exact: true }).click()
  await expect(input).toHaveValue('@图片1的新描述')
})

test('long mixed prompts keep mirror wrapping and scroll aligned after editing and resizing', async ({ page }, testInfo) => {
  const input = await openVideo(page)
  const long = ('中文 mixed text\t@图片1 🎬 ' + 'w'.repeat(60) + '\n').repeat(25)
  await input.fill(long)
  await input.press('Control+End')
  await expect.poll(async () => (await aligned(input)).inputScroll).toBeGreaterThan(0)
  await expect.poll(async () => {
    const current = await aligned(input)
    return Math.abs(current.inputScroll - current.scroll) + Math.abs(current.inputContent - current.content)
  }).toBeLessThanOrEqual(1)
  let geometry = await aligned(input)
  expect(geometry.width).toBe(geometry.inputWidth)
  expect(geometry.height).toBe(geometry.inputHeight)
  expect(geometry.font).toBe(geometry.mirrorFont)
  expect(geometry.scroll).toBeCloseTo(geometry.inputScroll, 0)
  expect(geometry.content).toBeCloseTo(geometry.inputContent, 0)
  await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
  const expanded = page.getByRole('textbox', { name: '提示词内容', exact: true })
  if (testInfo.project.name === 'desktop') {
    const box = (await expanded.boundingBox())!
    await page.mouse.move(box.x + box.width - 5, box.y + box.height - 5)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 5, box.y + box.height + 75, { steps: 12 })
    await page.mouse.up()
    expect((await expanded.boundingBox())!.height).toBeGreaterThan(box.height + 40)
  }
  await expanded.press('Control+End')
  await expect.poll(async () => {
    geometry = await aligned(expanded)
    return Math.abs(geometry.height - geometry.inputHeight) + Math.abs(geometry.scroll - geometry.inputScroll)
  }).toBeLessThanOrEqual(1)
  expect(geometry.content).toBeCloseTo(geometry.inputContent, 0)
  await expect(expanded).toHaveValue(long)
})

test('composition keeps native text visible and restores reference colors on commit', async ({ page }) => {
  const input = await openVideo(page)
  await input.fill('参考@图片1')
  await input.press('Control+End')
  await input.dispatchEvent('compositionstart')
  await expect(page.locator('.prompt-textarea-mirror')).toBeHidden()
  expect(await input.evaluate(element => getComputedStyle(element).webkitTextFillColor)).not.toBe('rgba(0, 0, 0, 0)')
  await page.keyboard.insertText('中文')
  await input.dispatchEvent('compositionend', { data: '中文' })
  await expect(page.locator('.prompt-textarea-mirror')).toBeVisible()
  await expect(input).toHaveValue('参考@图片1中文')
  await expect(page.getByRole('dialog')).not.toBeVisible()
})

test('reference contrast adapts to both themes and native text returns in forced colors', async ({ page }) => {
  const input = await openVideo(page)
  await input.fill('@图片1 与 @已移除图片2')
  for (const dark of [false, true]) {
    await page.locator('html').evaluate((element, dark) => element.classList.toggle('dark', dark), dark)
    const contrasts = await page.locator('.prompt-textarea-mirror mark').evaluateAll(marks => marks.map(mark => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')!
      const luminance = (color: string) => {
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722
      }
      const style = getComputedStyle(mark)
      const foreground = luminance(style.color)
      const background = luminance(style.backgroundColor)
      return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05)
    }))
    contrasts.forEach(contrast => expect(contrast).toBeGreaterThanOrEqual(4.5))
  }
  await page.emulateMedia({ forcedColors: 'active' })
  for (const dark of [false, true]) {
    await page.locator('html').evaluate((element, dark) => element.classList.toggle('dark', dark), dark)
    await expect(page.locator('.prompt-textarea-mirror')).toBeHidden()
    await expect(input).toHaveValue('@图片1 与 @已移除图片2')
    expect(await input.evaluate(element => getComputedStyle(element).webkitTextFillColor)).not.toBe('rgba(0, 0, 0, 0)')
    await input.dispatchEvent('compositionstart')
    const nativeColors = await input.evaluate(element => ({ color: getComputedStyle(element).color, fill: getComputedStyle(element).webkitTextFillColor }))
    expect(nativeColors.fill).toBe(nativeColors.color)
    await input.dispatchEvent('compositionend')
  }
})

test('visual colored references remain compact in inline and expanded video prompts', async ({ page }) => {
  const input = await openVideo(page)
  await input.fill(text)
  await page.getByRole('heading', { name: '视频创作', exact: true }).click()
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('client-prompt-reference-colors.png', { animations: 'disabled' })
  await page.getByRole('button', { name: '展开编辑画面描述', exact: true }).click()
  await expect(page).toHaveScreenshot('client-prompt-reference-editor-colors.png', { animations: 'disabled' })
})

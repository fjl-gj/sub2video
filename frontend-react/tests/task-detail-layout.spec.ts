import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { fixtureTask, mockApi } from './fixtures'
import type { TaskDetail } from '../src/features/tasks/types'
import type { TaskPayload } from '../src/features/create/types'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const videoBytes = readFileSync(fileURLToPath(new URL('../public/brand/auth/creator-studio-loop.mp4', import.meta.url)))
const videoUrl = 'https://media.example.test/task-alignment.mp4'
const imageUrl = 'https://media.example.test/task-alignment.png'
const dialogue = '<d>[Chinese] 六点前凑不够三万块，妈的药就要停了。</d>'
const structuredPrompt = `subject_definitions:
<Subject 1> 是 <Picture 1> 中的成年青年男性林峰，24岁，身穿黄黑色骑手服，额头微汗，手里攥着红色医院催缴单。
<Subject 2> 是 <Picture 2> 中的成年女性柳如烟，27岁，低盘发，身穿米白色针织衫、及膝牛仔裙与粉色围裙，手提保温汤桶。
两位角色的中文声线由模型原生生成，不上传参考音频，不将角色编号解释为素材编号。

summary:
[reference generation] 制作十五秒、三镜硬切的多参考视频。烈日下的外卖站大院里，林峰低头看催缴单，柳如烟推门进入院子送汤，二人在门口停下交谈。保持角色外貌、服装和站点环境一致，无画面字幕，无背景音乐。

retention_analysis:
<Subject 1> (appears in [Shot 1], [Shot 3]): fully_preserved - 黄黑骑手服和面部骨相保持一致，先攥紧催缴单，再抬头看向院门。
<Subject 2> (appears in [Shot 2], [Shot 3]): fully_preserved - 低盘发、米白针织衫和粉色围裙保持一致，汤桶始终由左手提着。

detailed_description:
2.5D半写实CG赛璐璐画风，夏日阳光明媚，面部骨相稳定，口型自然，不出现字幕或文字贴纸。
[Shot 1] 00:00.000至00:05.000，固定近景。<Subject 1> 站在院子角落，低头攥紧红色医院催缴单，眉头紧锁。他用沉稳清晰的中文低语：${dialogue}
[Shot 2] At 00:05.000, <scenetrans> 硬切。固定中景，<Subject 2> 从院门走进，左手提着汤桶，向右侧看去。她自然地说：<d>[Chinese] 林峰，先喝口汤，咱们一起想办法。</d>
[Shot 3] At 00:10.000, <scenetrans> 硬切。斜侧双人中景，<Subject 1> 抬头，<Subject 2> 站在他身前。两人不看镜头，短暂停顿后点头，不做额外夸张的手部动作。

overall_soundscape:
全片保持盛夏蝉鸣与院落底噪，第一镜有一次纸张轻响，第二镜有开门声和两次轻微脚步声。中文对白清晰连贯，环境声不盖过人声。

non_diegetic_music:
N/A`

const secondStructuredPrompt = `subject_definitions:
<Subject 1> 是 <Picture 1> 中的成年青年林峰，身穿黄黑骑手服，保持相同面孔和服装细节。
<Subject 7> 是 <Picture 2> 中的星火外卖站院子与门口环境。人物编号7仅代表环境身份，图片引用仍然是2。

summary:
[reference generation] 十五秒、两镜的院门告别片段。林峰收好催缴单，推开院门，回头说话后走向停在门口的外卖车。由模型生成中文对白、脚步声与门轴声，不添加字幕或背景音乐。

retention_analysis:
<Subject 1>: fully_preserved - 保持骑手服、脸部轮廓与发型，动作连贯，不凭空更换衣服。
<Subject 7>: fully_preserved - 门框、地面、院墙与外卖车的位置保持一致，正午光线与上一片段连续。

detailed_description:
2.5D半写实CG赛璐璐风格，稳定面部骨相与自然口型。
[Shot 1] 00:00.000至00:08.000，Static Shot，中景。<Subject 1> 将红色催缴单折好放进口袋，左手推开院门，走出两步后停下，回头看向院内。
[Shot 2] At 00:08.000, <scenetrans> 硬切。固定近景，<Subject 1> 以坚定但自然的青年男声说：<d>[Chinese] 我会把钱凑齐的，你们放心。</d> 他说完后轻轻点头，随后转身走向外卖车。
画面文字按原文保留在提示词中："门口" & <角色>，不可当作HTML执行。

overall_soundscape:
盛夏蝉鸣贯穿全片；一次短促门轴声，四次轻微脚步声；台词清晰，口型同步，结尾保留半秒自然环境声。

non_diegetic_music:
N/A`

type Detail = TaskDetail & { durationSec: number }

function detail(patch: Partial<Detail> = {}): Detail {
  return {
    ...fixtureTask, id: 'tsk_alignment', kind: 'video', title: structuredPrompt.slice(0, 36),
    mode: '多图生成视频', prompt: structuredPrompt, duration: '15 秒', durationSec: 15,
    status: '生成中', progress: 35, aspectRatio: '16:9', generateAudio: true,
    deliveryStatus: 'not_ready', downloadUrl: '', refundAmount: 0, failureReason: '', executionWaiting: false,
    createdAt: '2026-11-16T02:00:00Z', updatedAt: '2026-11-16T02:00:00Z', ...patch,
  }
}

async function setup(page: Page, patch: Partial<Detail> = {}) {
  await mockApi(page)
  const state = { task: detail(patch), writes: [] as string[] }
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/v1/client/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) state.writes.push(`${request.method()} ${path}`)
  })
  await page.route(/\/api\/v1\/client\/tasks\/tsk_alignment(?:\?|$)/, route => route.fulfill({ json: state.task }))
  await page.route(videoUrl, route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '')
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Math.min(Number(range[2]), videoBytes.length - 1) : videoBytes.length - 1
      return route.fulfill({ status: 206, contentType: 'video/mp4', headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${videoBytes.length}` }, body: videoBytes.subarray(start, end + 1) })
    }
    return route.fulfill({ contentType: 'video/mp4', headers: { 'Accept-Ranges': 'bytes' }, body: videoBytes })
  })
  await page.route(imageUrl, route => route.fulfill({ contentType: 'image/png', body: png }))
  await page.goto('/app/tasks/tsk_alignment')
  await expect(page.getByRole('heading', { name: '生成结果', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '创作参数', exact: true })).toBeVisible()
  return state
}

async function assertLayout(page: Page) {
  const main = page.getByRole('region', { name: '生成结果', exact: true })
  const aside = page.locator('.task-detail-aside')
  await expect(main).toHaveClass(/task-detail-main/)
  await expect(page.locator('.task-detail-layout')).toHaveCSS('display', 'grid')
  const left = await main.boundingBox(), right = await aside.boundingBox()
  expect(left).not.toBeNull()
  expect(right).not.toBeNull()
  if (page.viewportSize()!.width > 1100) {
    expect(Math.abs(left!.y - right!.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(left!.y + left!.height - right!.y - right!.height)).toBeLessThanOrEqual(1)
    expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.width)
  } else {
    expect(right!.y).toBeGreaterThanOrEqual(left!.y + left!.height - 1)
    expect(Math.abs(left!.x - right!.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(left!.width - right!.width)).toBeLessThanOrEqual(1)
  }
  const recipe = (element: Element) => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, border: style.borderTopColor, width: style.borderTopWidth, radius: style.borderRadius, shadow: style.boxShadow }
  }
  expect(await main.evaluate(recipe)).toEqual(await aside.evaluate(recipe))
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth)).toBeLessThanOrEqual(1)
  expect(await page.locator('.workspace-scroll').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
}

const states: Array<{ name: string; patch: Partial<Detail>; heading: string; short?: boolean }> = [
  { name: 'queued with the old 36-character prompt prefix', patch: { status: '排队中', progress: 0 }, heading: '多图视频 · 15秒' },
  { name: 'generating with the backend 20-character prompt prefix', patch: { title: Array.from(structuredPrompt).slice(0, 20).join('') }, heading: '多图视频 · 15秒' },
  { name: 'completed video with a second structured prompt', patch: { prompt: secondStructuredPrompt, title: secondStructuredPrompt.slice(0, 36), status: '已完成', progress: 100, deliveryStatus: 'ready', downloadUrl: videoUrl }, heading: '多图视频 · 15秒' },
  { name: 'completed image with a custom title', patch: { kind: 'image', title: '林峰的骑手服人物海报', mode: '图片创作', status: '已完成', progress: 100, deliveryStatus: 'ready', downloadUrl: imageUrl, results: [{ id: 'result_image', url: imageUrl, mimeType: 'image/png', width: 1536, height: 1024 }], imageParams: { modelId: 'image_flare', modelCode: 'gpt-image-2', size: '1536x1024', quality: 'low', count: 1 } }, heading: '林峰的骑手服人物海报' },
  { name: 'failed long-prompt task with a custom title', patch: { title: '母亲的催缴单：开场镜头', status: '失败', progress: 100, failureReason: '生成未完成，费用已退回。', refundAmount: .18 }, heading: '母亲的催缴单：开场镜头' },
  { name: 'short ordinary prompt on a 320 by 568 phone', patch: { prompt: '清晨的海岸，镜头缓缓向前推进。', title: '清晨的海岸', status: '排队中', progress: 0 }, heading: '清晨的海岸', short: true },
]

for (const scenario of states) {
  test(`task panels align for ${scenario.name}`, async ({ page }, info) => {
    if (scenario.short && info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
    const state = await setup(page, scenario.patch)
    await expect(page.getByRole('heading', { level: 1, name: scenario.heading, exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).not.toContainText('subject_definitions')
    await assertLayout(page)
    const preview = page.getByRole('region', { name: '画面描述预览', exact: true }).locator('p')
    expect(await preview.textContent()).toBe(state.task.prompt)
    const geometry = await preview.evaluate(element => ({ height: element.getBoundingClientRect().height, line: Number.parseFloat(getComputedStyle(element).lineHeight) }))
    expect(geometry.height).toBeLessThanOrEqual(geometry.line * 6 + 1)
    if (state.task.deliveryStatus === 'ready') {
      const media = page.getByRole('region', { name: '生成结果', exact: true }).locator(state.task.kind === 'image' ? 'img' : 'video')
      await expect(media).toBeVisible()
      await expect(media).toHaveCSS('object-fit', 'contain')
      if (state.task.kind === 'image') await expect.poll(() => media.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      else await expect.poll(() => media.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2)
      await assertLayout(page)
    }
    expect(state.writes).toEqual([])
  })
}

test('the task detail switches to stacked cards at the 1100 pixel breakpoint', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1000 })
  const state = await setup(page)
  await assertLayout(page)
  expect(state.writes).toEqual([])
})

test('visual task detail alignment preserves both complete structured prompts in the explicit full-text view', async ({ page }) => {
  const state = await setup(page)
  await expect(page.getByRole('heading', { level: 1, name: '多图视频 · 15秒', exact: true })).toBeVisible()
  await assertLayout(page)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: test.info().outputPath('task-detail-alignment-review.png'), fullPage: true, animations: 'disabled' })
  await expect(page).toHaveScreenshot('task-detail-alignment.png', { fullPage: true, animations: 'disabled' })
  const trigger = page.getByRole('button', { name: '放大查看画面描述', exact: true })
  const dialog = page.getByRole('dialog', { name: '画面描述', exact: true })
  for (const original of [structuredPrompt, secondStructuredPrompt]) {
    if (original === secondStructuredPrompt) {
      state.task = { ...state.task, prompt: original, title: original.slice(0, 36) }
      await page.getByRole('button', { name: '刷新状态', exact: true }).click()
    }
    await expect(page.getByRole('region', { name: '画面描述预览', exact: true }).locator('p')).toHaveText(original)
    await trigger.scrollIntoViewIfNeeded()
    await trigger.click()
    const full = dialog.getByRole('region', { name: '完整画面描述', exact: true })
    expect(await full.textContent()).toBe(original)
    await expect(full.locator('img, script, input, textarea, [contenteditable="true"]')).toHaveCount(0)
    await expect(full).toHaveCSS('white-space', 'pre-wrap')
    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
    await expect(trigger).toBeFocused()
    await expect(page.getByRole('heading', { level: 1, name: '多图视频 · 15秒', exact: true })).toBeVisible()
  }
  expect(state.writes).toEqual([])
})

test('a newly confirmed structured multi-image video submits a readable title and the original prompt', async ({ page }) => {
  await mockApi(page)
  const tasks: TaskPayload[] = []
  const estimates: Array<Record<string, unknown>> = []
  let uploads = 0
  await page.route('**/api/v1/client/create/options?*', route => {
    const multi = new URL(route.request().url()).searchParams.get('modeId') === 'mode_multi'
    return route.fulfill({ json: {
      durations: [15], resolutions: ['768p'], aspectRatios: ['16:9'], defaultDuration: 15, defaultResolution: '768p',
      supportsGeneratedAudio: multi, minImages: multi ? 1 : 0, maxImages: 9, maxReferenceAudios: multi ? 3 : 0,
    } })
  })
  await page.route(/\/api\/v1\/client\/uploads$/, route => {
    uploads++
    return route.fulfill({ status: 201, json: { id: `upl_layout_${uploads}`, fileName: '角色参考.png' } })
  })
  await page.route('**/api/v1/client/tasks/estimate', route => {
    estimates.push(route.request().postDataJSON())
    return route.fulfill({ json: { available: true, selection: { carrier: { id: 'carrier_minimax', name: 'MiniMax' }, model: { id: 'model_h3', name: 'H3' } }, billing: { estimatedTotal: .45, currency: 'CNY', pricePerSecond: .03 } } })
  })
  await page.route(/\/api\/v1\/client\/tasks$/, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    tasks.push(route.request().postDataJSON() as TaskPayload)
    return route.fulfill({ status: 201, json: { task: { id: 'tsk_layout_new' } } })
  })
  await page.route('**/api/v1/client/tasks/tsk_layout_new', route => route.fulfill({ json: detail({ id: 'tsk_layout_new', title: '多图视频 · 15秒', status: '排队中', progress: 0 }) }))
  await page.goto('/app/create')
  await expect(page.getByRole('button', { name: '创作偏好', exact: true })).toBeEnabled()
  await page.getByRole('tab', { name: '多图参考', exact: true }).click()
  const images = page.getByLabel('添加本地参考图', { exact: true })
  await expect(images).toBeEnabled()
  await images.setInputFiles([1, 2].map(number => ({ name: `角色${number}.png`, mimeType: 'image/png', buffer: png })))
  await expect(page.getByRole('button', { name: '管理参考图片', exact: true })).toContainText('2')
  await expect(page.getByRole('tab', { name: '多图参考', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: '创作偏好', exact: true }).click()
  const preferences = page.getByRole('dialog', { name: '创作偏好设置', exact: true })
  await expect(preferences.getByRole('combobox', { name: '时长', exact: true })).toContainText('15 秒')
  await expect(preferences.getByRole('switch', { name: '自动生成音频', exact: true })).toHaveAttribute('aria-disabled', 'false')
  await preferences.getByRole('switch', { name: '自动生成音频', exact: true }).check()
  await preferences.getByRole('button', { name: '收起创作偏好', exact: true }).click()
  await page.getByLabel('画面描述', { exact: true }).fill(structuredPrompt)
  await page.getByRole('button', { name: '预估费用', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '生成视频', exact: true }).click()
  await page.getByRole('button', { name: '确认并生成', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/tasks\/tsk_layout_new$/)
  expect(tasks).toHaveLength(1)
  expect(tasks[0]).toMatchObject({ title: '多图视频 · 15秒', prompt: structuredPrompt, modeId: 'mode_multi', durationSec: 15, generateAudio: true, sourceMeta: { refs: [{ type: 'upload', id: 'upl_layout_1' }, { type: 'upload', id: 'upl_layout_2' }] } })
  expect(tasks[0].prompt).toContain(dialogue)
  expect(estimates).toHaveLength(1)
  expect(estimates[0].prompt).toBe(structuredPrompt)
  await expect(page.getByRole('heading', { level: 1, name: '多图视频 · 15秒', exact: true })).toBeVisible()
})

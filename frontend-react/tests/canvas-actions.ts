import type { Page } from '@playwright/test'

const menuLabels: Record<string, string> = {
  向左移动选中内容: '向左移动', 向右移动选中内容: '向右移动', 向上移动选中内容: '向上移动', 向下移动选中内容: '向下移动',
  将图片用作参考: '用作参考', 用图片生成视频: '用图片生成视频', 编辑文本: '编辑文本', 复制选中内容: '再放一份', 从画布移除选中内容: '从画布移除',
}

export async function canvasAction(page: Page, name: string) {
  const direct = page.getByRole('button', { name, exact: true })
  if (await direct.isVisible()) return direct.click()
  await page.getByRole('button', { name: '更多选中内容操作', exact: true }).click()
  await page.getByRole('menuitem', { name: menuLabels[name] || name, exact: true }).click()
}

export async function canvasActionControl(page: Page, name: string) {
  const direct = page.getByRole('button', { name, exact: true })
  if (await direct.isVisible()) return direct
  await page.getByRole('button', { name: '更多选中内容操作', exact: true }).click()
  return page.getByRole('menuitem', { name: menuLabels[name] || name, exact: true })
}

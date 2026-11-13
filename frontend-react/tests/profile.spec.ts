import { expect, test, type Page } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

async function profileApi(page: Page) {
  await mockApi(page, { admin: false })
  let current = { ...fixtureUser, role: 'user', createdAt: '2026-11-10T02:00:00Z' }
  const writes: unknown[] = []
  await page.route('**/api/v1/auth/me', route => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as { displayName: string }
      writes.push(body)
      current = { ...current, displayName: body.displayName }
      return route.fulfill({ json: { id: current.id, email: current.email, displayName: current.displayName, createdAt: current.createdAt } })
    }
    return route.fulfill({ json: current })
  })
  return writes
}

test('profile updates only nickname and synchronizes the account menu after reload', async ({ page }) => {
  const writes = await profileApi(page)
  await page.goto('/app/profile')
  await expect(page.getByRole('heading', { name: '个人资料' })).toBeVisible()
  await expect(page.getByText(fixtureUser.email, { exact: true })).toBeVisible()
  await expect(page.getByText('2026年11月10日', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled()
  await page.getByLabel('昵称', { exact: true }).fill('  新昵称 🎬  ')
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('已保存')
  await expect(page.getByRole('button', { name: '新昵称 🎬', exact: true }).first()).toBeVisible()
  expect(writes).toEqual([{ displayName: '新昵称 🎬' }])
  await page.reload()
  await expect(page.getByLabel('昵称', { exact: true })).toHaveValue('新昵称 🎬')
  await expect(page.getByText(fixtureUser.id, { exact: true })).toBeVisible()
})

test('profile validates Unicode length and preserves the entered nickname after a save failure', async ({ page }) => {
  const writes = await profileApi(page)
  await page.goto('/app/profile')
  await page.getByLabel('昵称', { exact: true }).fill('镜'.repeat(65))
  await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled()
  await expect(page.getByText('昵称需为 1–64 个字符，且不能包含控制字符。')).toBeVisible()
  expect(writes).toEqual([])
  await page.route('**/api/v1/auth/me', route => route.request().method() === 'PATCH' ? route.fulfill({ status: 503, json: { message: '个人资料保存失败，请重试' } }) : route.fallback())
  await page.getByLabel('昵称', { exact: true }).fill('保留输入')
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(1)
  await expect(page.getByRole('alert')).toContainText('个人资料保存失败，请重试')
  await expect(page.getByLabel('昵称', { exact: true })).toHaveValue('保留输入')
  await expect(page.getByRole('button', { name: fixtureUser.displayName, exact: true }).first()).toBeVisible()
})

test('visual profile', async ({ page }) => {
  await profileApi(page)
  await page.goto('/app/profile')
  await expect(page.getByLabel('昵称', { exact: true })).toHaveValue(fixtureUser.displayName)
  await expect(page.getByText('2026年11月10日', { exact: true })).toBeVisible()
  await expect(page).toHaveScreenshot('profile.png', { fullPage: true, animations: 'disabled' })
})

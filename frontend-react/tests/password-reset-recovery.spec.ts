import { expect, test } from '@playwright/test'
import { mockApi } from './fixtures'

test('password reset rejects excessive UTF-8 length and retries a temporary failure with the same link', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.route('**/api/v1/settings/public', route => route.fulfill({ json: { passwordResetEnabled: true } }))
  const requests: { email: string; token: string; newPassword: string }[] = []
  await page.route('**/api/v1/auth/reset-password', route => {
    requests.push(route.request().postDataJSON())
    return requests.length === 1
      ? route.fulfill({ status: 503, json: { message: '暂时无法更新密码，请使用当前链接重试；如已更新成功，可直接登录' } })
      : route.fulfill({ json: { status: 'ok' } })
  })
  await page.goto('/auth/reset-password?email=creator%40example.test&token=fixture-reset-token')
  const password = page.getByLabel('新密码', { exact: true })
  const confirmation = page.getByLabel('确认新密码', { exact: true })
  await password.fill('密'.repeat(25))
  await confirmation.fill('密'.repeat(25))
  await page.getByRole('button', { name: '保存新密码', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('最多 72 字节')
  expect(requests).toHaveLength(0)
  await password.fill('Replacement-password!')
  await confirmation.fill('Replacement-password!')
  await page.getByRole('button', { name: '保存新密码', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('当前链接重试')
  await expect(password).toHaveValue('Replacement-password!')
  await page.getByRole('button', { name: '保存新密码', exact: true }).click()
  await expect(page.getByRole('heading', { name: '密码已更新', exact: true })).toBeVisible()
  expect(requests).toHaveLength(2)
  expect(requests[1]).toEqual(requests[0])
})

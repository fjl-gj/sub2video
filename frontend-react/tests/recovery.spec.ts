import { expect, test } from '@playwright/test'
import { mockApi } from './fixtures'

test('disabled password recovery is honest and makes no email request', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  let writes = 0
  await page.route('**/api/v1/auth/forgot-password', route => { writes++; return route.fulfill({ json: { status: 'ok' } }) })
  await page.goto('/auth/forgot-password')
  await expect(page.getByText('密码找回暂未开放，请联系管理员重置密码。')).toBeVisible()
  await expect(page.getByRole('button', { name: '发送重置邮件' })).toHaveCount(0)
  expect(writes).toBe(0)
})

test('enabled recovery submits only the email and preserves a failed request for retry', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.route('**/api/v1/settings/public', route => route.fulfill({ json: { passwordResetEnabled: true } }))
  let writes = 0
  await page.route('**/api/v1/auth/forgot-password', route => {
    expect(route.request().postDataJSON()).toEqual({ email: 'creator@example.test' })
    writes++
    return route.fulfill(writes === 1 ? { status: 503, json: { message: '邮件请求暂不可用' } } : { json: { status: 'ok' } })
  })
  await page.goto('/auth/forgot-password')
  await page.getByLabel('注册邮箱').fill('creator@example.test')
  await page.getByRole('button', { name: '发送重置邮件' }).click()
  await expect(page.getByRole('alert')).toContainText('邮件请求暂不可用')
  await expect(page.getByLabel('注册邮箱')).toHaveValue('creator@example.test')
  await page.getByRole('button', { name: '发送重置邮件' }).click()
  await expect(page.getByRole('heading', { name: '请查收邮件' })).toBeVisible()
  expect(writes).toBe(2)
})

test('reset requires a token and matching passwords then uses the real reset contract', async ({ page }) => {
  await mockApi(page, { anonymous: true })
  await page.route('**/api/v1/settings/public', route => route.fulfill({ json: { passwordResetEnabled: true } }))
  let writes = 0
  await page.route('**/api/v1/auth/reset-password', route => {
    writes++
    expect(route.request().postDataJSON()).toEqual({ email: 'creator@example.test', token: 'fixture-reset', newPassword: 'NewFixture123!' })
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.goto('/auth/reset-password?email=creator%40example.test')
  await expect(page.getByRole('button', { name: '保存新密码' })).toBeDisabled()
  await page.goto('/auth/reset-password?email=creator%40example.test&token=fixture-reset')
  await page.getByLabel('新密码', { exact: true }).fill('NewFixture123!')
  await page.getByLabel('确认新密码').fill('Different123!')
  await page.getByRole('button', { name: '保存新密码' }).click()
  await expect(page.getByRole('alert')).toContainText('两次一致')
  expect(writes).toBe(0)
  await page.getByLabel('确认新密码').fill('NewFixture123!')
  await page.getByRole('button', { name: '保存新密码' }).click()
  await expect(page.getByRole('heading', { name: '密码已更新' })).toBeVisible()
  expect(writes).toBe(1)
})

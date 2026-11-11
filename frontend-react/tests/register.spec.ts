import { expect, test } from '@playwright/test'
import { fixtureUser, mockApi } from './fixtures'

test('closed registration does not expose a submit form or send registration requests', async ({
  page,
}) => {
  await mockApi(page, { anonymous: true })
  let registrations = 0
  await page.route('**/api/v1/settings/public', (route) =>
    route.fulfill({
      json: { registrationEnabled: false, emailVerifyEnabled: false },
    }),
  )
  await page.route('**/api/v1/auth/register', async (route) => {
    registrations += 1
    await route.fulfill({ status: 403, json: { message: '暂停注册' } })
  })
  await page.goto('/auth/register')
  await expect(
    page.getByText('新账号注册暂未开放，已有账号可以继续登录。'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '注册并进入' })).toHaveCount(0)
  await expect(page.getByLabel('邮箱', { exact: true })).toHaveCount(0)
  expect(registrations).toBe(0)
  await expect(page.getByRole('link', { name: '返回登录' })).toBeVisible()
})

test('failed public settings keep registration closed until the settings are loaded', async ({
  page,
}) => {
  await mockApi(page, { anonymous: true })
  let settingsFail = true
  await page.route('**/api/v1/settings/public', (route) =>
    settingsFail
      ? route.fulfill({ status: 503, json: { message: '设置暂不可用' } })
      : route.fulfill({
          json: { registrationEnabled: true, emailVerifyEnabled: false },
        }),
  )
  await page.goto('/auth/register')
  await expect(page.getByText('无法获取注册设置，请稍后重试。')).toBeVisible()
  await expect(page.getByRole('button', { name: '注册并进入' })).toHaveCount(0)
  settingsFail = false
  await page.getByRole('button', { name: '重新加载注册设置' }).click()
  await expect(page.getByLabel('昵称', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '注册并进入' })).toBeDisabled()
})

test('verification countdown works and an invalid code preserves the form', async ({
  page,
}) => {
  await mockApi(page, { anonymous: true })
  await page.route('**/api/v1/settings/public', (route) =>
    route.fulfill({
      json: { registrationEnabled: true, emailVerifyEnabled: true },
    }),
  )
  await page.route('**/api/v1/auth/send-verify-code', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      email: 'new@example.test',
    })
    await route.fulfill({ json: { countdown: 60 } })
  })
  await page.route('**/api/v1/auth/register', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      email: 'new@example.test',
      password: 'Newpass123!',
      displayName: '新创作者',
      verifyCode: '123456',
    })
    await route.fulfill({
      status: 400,
      json: { code: 'INVALID_VERIFY_CODE', message: '验证码无效或已过期' },
    })
  })
  await page.goto('/auth/register')
  await page.getByLabel('昵称', { exact: true }).fill('新创作者')
  await page.getByLabel('邮箱', { exact: true }).fill('new@example.test')
  await page.getByLabel('密码', { exact: true }).fill('Newpass123!')
  await page.getByRole('button', { name: '显示密码' }).click()
  await expect(page.getByLabel('密码', { exact: true })).toHaveAttribute(
    'type',
    'text',
  )
  await page.getByRole('button', { name: '发送验证码' }).click()
  await expect(
    page.getByRole('button', { name: /\d+ 秒后重发/ }),
  ).toBeDisabled()
  await expect(
    page.getByText('验证码已请求，请检查邮箱及垃圾邮件。'),
  ).toBeVisible()
  await page.getByLabel('邮箱验证码', { exact: true }).fill('123456')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '注册并进入' }).click()
  await expect(
    page.getByText('验证码无效或已过期', { exact: true }),
  ).toBeVisible()
  await expect(page.getByLabel('昵称', { exact: true })).toHaveValue('新创作者')
  await expect(page.getByLabel('邮箱', { exact: true })).toHaveValue(
    'new@example.test',
  )
  await expect(page.getByLabel('密码', { exact: true })).toHaveValue(
    'Newpass123!',
  )
  await expect(page.getByRole('checkbox')).toBeChecked()
  await page.getByLabel('邮箱', { exact: true }).fill('another@example.test')
  await expect(page.getByLabel('邮箱验证码', { exact: true })).toBeEmpty()
  await expect(page.getByRole('button', { name: '发送验证码' })).toBeEnabled()
})

for (const destination of ['/app/assets', '/admin/customers', '/app/../admin/customers', 'https://external.example.test/']) {
  test(`registration keeps only a safe internal destination: ${destination}`, async ({
    page,
  }) => {
    await mockApi(page, { anonymous: true })
    let registrations = 0
    await page.route('**/api/v1/settings/public', (route) =>
      route.fulfill({
        json: { registrationEnabled: true, emailVerifyEnabled: false },
      }),
    )
    await page.route('**/api/v1/auth/register', async (route) => {
      registrations += 1
      expect(route.request().postDataJSON()).toEqual({
        email: 'new@example.test',
        password: 'Newpass123!',
        displayName: '新创作者',
        verifyCode: '',
      })
      await route.fulfill({
        status: 201,
        json: {
          token: {
            accessToken: 'registered-access',
            refreshToken: 'registered-refresh',
          },
          user: {
            ...fixtureUser,
            email: 'new@example.test',
            displayName: '新创作者',
            role: 'user',
          },
        },
      })
    })
    await page.goto(
      `/auth/register?${new URLSearchParams({ redirect: destination })}`,
    )
    await page.getByLabel('昵称', { exact: true }).fill('新创作者')
    await page.getByLabel('邮箱', { exact: true }).fill('new@example.test')
    await page.getByLabel('密码', { exact: true }).fill('Newpass123!')
    await expect(
      page.getByRole('button', { name: '注册并进入' }),
    ).toBeDisabled()
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: '注册并进入' }).click()
    await expect(page).toHaveURL(
      destination === '/app/assets' ? /\/app\/assets$/ : /\/app\/create$/,
    )
    expect(registrations).toBe(1)
    await expect(
      page.getByRole('heading', {
        name: destination === '/app/assets' ? '资产' : '视频创作',
        exact: true,
      }),
    ).toBeVisible()
  })
}

import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

async function setup(page: Page, options: { enabled?: boolean; verify?: boolean; required?: boolean } = {}) {
  await mockApi(page, { anonymous: true })
  await page.route('**/api/v1/settings/public', route => route.fulfill({ json: {
    registrationEnabled: options.enabled ?? true,
    emailVerifyEnabled: options.verify ?? false,
    invitationRequired: options.required ?? true,
  } }))
}

async function fillRegistration(page: Page) {
  await page.getByLabel('昵称', { exact: true }).fill('邀请体验者')
  await page.getByLabel('邮箱', { exact: true }).fill('guest@example.test')
  await page.getByLabel('密码', { exact: true }).fill('Invitepass123!')
  await page.getByRole('checkbox').check()
}

test('invitation registration requires a code and preserves an invalid submission', async ({ page }) => {
  await setup(page)
  let registrations = 0
  await page.route('**/api/v1/auth/register', async route => {
    registrations++
    expect(route.request().postDataJSON()).toEqual({
      email: 'guest@example.test', password: 'Invitepass123!', displayName: '邀请体验者', verifyCode: '', inviteCode: 'INVALID-CODE',
    })
    await route.fulfill({ status: 400, json: { code: 'INVITATION_INVALID', message: '邀请码无效、已过期、已用完或不适用于此邮箱' } })
  })
  await page.goto('/auth/register')
  await fillRegistration(page)
  await expect(page.getByRole('button', { name: '注册并进入' })).toBeDisabled()
  await page.getByLabel('邀请码', { exact: true }).fill('INVALID-CODE')
  await page.getByRole('button', { name: '注册并进入' }).click()
  await expect(page.getByText('邀请码无效、已过期、已用完或不适用于此邮箱', { exact: true })).toBeVisible()
  await expect(page.getByLabel('邀请码', { exact: true })).toHaveValue('INVALID-CODE')
  await expect(page.getByLabel('昵称', { exact: true })).toHaveValue('邀请体验者')
  await expect(page.getByLabel('密码', { exact: true })).toHaveValue('Invitepass123!')
  expect(registrations).toBe(1)
})

test('share fragment prefills the code and email-code request includes it', async ({ page }) => {
  await setup(page, { verify: true })
  await page.route('**/api/v1/auth/send-verify-code', async route => {
    expect(route.request().postDataJSON()).toEqual({ email: 'guest@example.test', inviteCode: 'INV-SHARED-EXAMPLE' })
    await route.fulfill({ json: { countdown: 60 } })
  })
  await page.goto('/auth/register#invite=INV-SHARED-EXAMPLE')
  await expect(page.getByLabel('邀请码', { exact: true })).toHaveValue('INV-SHARED-EXAMPLE')
  await page.getByLabel('邮箱', { exact: true }).fill('guest@example.test')
  await page.getByRole('button', { name: '发送验证码' }).click()
  await expect(page.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
  await page.getByLabel('邮箱验证码', { exact: true }).fill('123456')
  await page.getByLabel('邀请码', { exact: true }).fill('INV-CHANGED')
  await expect(page.getByLabel('邮箱验证码', { exact: true })).toBeEmpty()
  await expect(page.getByRole('button', { name: '发送验证码' })).toBeEnabled()
  await expect(page.getByText('验证码已请求，请检查邮箱及垃圾邮件。')).toHaveCount(0)
})

test('changing the invitation ignores an older in-flight email-code response', async ({ page }) => {
  await setup(page, { verify: true })
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let requested = false
  await page.route('**/api/v1/auth/send-verify-code', async route => {
    requested = true
    await pending
    await route.fulfill({ json: { countdown: 60 } })
  })
  await page.goto('/auth/register#invite=INV-OLD')
  await page.getByLabel('邮箱', { exact: true }).fill('guest@example.test')
  await page.getByRole('button', { name: '发送验证码' }).click()
  await expect.poll(() => requested).toBe(true)
  await page.getByLabel('邀请码', { exact: true }).fill('INV-NEW')
  const completed = page.waitForResponse('**/api/v1/auth/send-verify-code')
  release()
  await completed
  await expect(page.getByRole('button', { name: '发送验证码' })).toBeEnabled()
  await expect(page.getByText('验证码已请求，请检查邮箱及垃圾邮件。')).toHaveCount(0)
})

test('a valid-looking share code cannot bypass closed registration', async ({ page }) => {
  await setup(page, { enabled: false })
  let requests = 0
  await page.route('**/api/v1/auth/register', route => {
    requests++
    return route.fulfill({ status: 403, json: { message: '暂停注册' } })
  })
  await page.goto('/auth/register#invite=INV-SHARED-EXAMPLE')
  await expect(page.getByText('新账号注册暂未开放，已有账号可以继续登录。')).toBeVisible()
  await expect(page.getByLabel('邀请码', { exact: true })).toHaveCount(0)
  expect(requests).toBe(0)
})

test('invitation registration visual keeps all controls reachable', async ({ page }) => {
  await setup(page, { verify: true })
  await page.goto('/auth/register#invite=INV-SHARED-EXAMPLE')
  await expect(page.getByLabel('邀请码', { exact: true })).toBeVisible()
  await expect(page).toHaveScreenshot('invitation-registration.png', { fullPage: true })
  await page.getByRole('button', { name: '注册并进入' }).scrollIntoViewIfNeeded()
  const rect = await page.getByRole('button', { name: '注册并进入' }).boundingBox()
  expect(rect).not.toBeNull()
  expect(rect!.y).toBeGreaterThanOrEqual(0)
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

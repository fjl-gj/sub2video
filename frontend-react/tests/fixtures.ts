import { expect, type Page } from '@playwright/test'

export async function fillPrompt(page: Page, label: '画面描述' | '图片描述', value: string) {
  await page.getByRole('button', { name: `展开编辑${label}`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: `编辑${label}`, exact: true })
  await dialog.getByRole('textbox', { name: '提示词内容', exact: true }).fill(value)
  await dialog.getByRole('button', { name: '应用提示词', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByLabel(label, { exact: true })).toHaveValue(value)
}

export const fixtureUser = {
  id: 'usr_fixture',
  email: 'creator@example.test',
  displayName: '林默',
  role: 'admin',
  workspaceName: '我的工作空间',
  balance: 256,
}
export const fixtureTask = {
  id: 'tsk_1',
  title: '海边的一镜',
  mode: '文生视频',
  status: '已完成',
  progress: 100,
  duration: '6 秒',
  durationSec: 6,
  resolution: '768P',
  cost: 0.18,
  time: '11-10 10:00',
  thumbUrl: '',
  savedToProject: false,
  canCancel: false,
  user: '林默',
  userEmail: 'creator@example.test',
  provider: 'autodl',
  upstreamTaskId: 'upstream_1',
  upstreamStatus: 'SUCCESS',
  failReason: '',
}
const customer = {
  id: 'cus_1',
  email: 'creator@example.test',
  displayName: '林默',
  role: 'user',
  status: 'active',
  balance: 256,
  taskCount: 1,
  createdAt: '2026-11-10T02:00:00Z',
}
const supplier = {
  id: 'sup_1',
  code: 'autodl',
  name: 'AutoDL',
  baseUrl: 'https://supplier.example.test',
  enabled: true,
  hasToken: true,
  status: '就绪',
}
const project = {
  id: 'prj_1',
  name: '我的第一部短片',
  desc: '',
  createdAt: '2026-11-10',
  trashed: false,
  fileCount: 0,
  isDefault: true,
}

export async function mockApi(
  page: Page,
  options?: { admin?: boolean; anonymous?: boolean; portal?: 'client' | 'admin' },
) {
  const user = {
    ...fixtureUser,
    role: options?.admin === false ? 'user' : 'admin',
  }
  await page.addInitScript(
    ({ anonymous, portal }) => {
      if (localStorage.getItem('fixture-initialized')) return
      localStorage.setItem('fixture-initialized', '1')
      if (!anonymous) {
        const target = portal || (/^\/admin(?:\/|$)/.test(window.location.pathname) ? 'admin' : 'client')
        localStorage.setItem(
          `s2v_${target}_auth_session`,
          JSON.stringify({
            id: 'fixture-session',
            accessToken: 'fixture-access',
            refreshToken: 'fixture-refresh',
            reason: 'authenticated',
          }),
        )
        localStorage.setItem(`s2v_${target}_access_token`, 'fixture-access')
        localStorage.setItem(`s2v_${target}_refresh_token`, 'fixture-refresh')
      }
    },
    { anonymous: !!options?.anonymous, portal: options?.portal },
  )
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1', '')
    const pageNumber = Number(url.searchParams.get('page') || 1)
    const pageSize = Number(url.searchParams.get('pageSize') || 20)
    const list = (items: unknown[]) => ({
      items,
      total: items.length,
      page: pageNumber,
      pageSize,
    })
    if (path === '/auth/me') return route.fulfill({ json: user })
    if (path === '/auth/login')
      return route.fulfill({
        json: {
          token: {
            accessToken: 'fixture-access',
            refreshToken: 'fixture-refresh',
            expiresIn: 1800,
            tokenType: 'Bearer',
          },
          user,
        },
      })
    if (path === '/auth/refresh')
      return route.fulfill({
        json: {
          token: {
            accessToken: 'fixture-access-new',
            refreshToken: 'fixture-refresh-new',
          },
        },
      })
    if (path === '/auth/logout')
      return route.fulfill({ json: { status: 'ok' } })
    if (path === '/settings/public')
      return route.fulfill({
        json: {
          emailVerifyEnabled: false,
          passwordResetEnabled: false,
          registrationEnabled: true,
        },
      })
    if (path === '/admin/video-pricing' && route.request().method() === 'GET')
      return route.fulfill({ json: { revision: 0, enabled: false, defaultMultiplier: 1.2, modelOverrides: [] } })
    if (path === '/client/wallet')
      return route.fulfill({ json: { balance: 256, products: [] } })
    if (path === '/client/wallet/transactions')
      return route.fulfill({
        json: list([
          {
            id: 'txn_1',
            type: '任务消费',
            amount: -0.18,
            desc: '海边的一镜',
            time: '11-10 10:00',
          },
        ]),
      })
    if (path === '/client/projects')
      return route.fulfill({
        json:
          req.method() === 'POST'
            ? {
                project: {
                  ...project,
                  name: (req.postDataJSON() as { name: string }).name,
                },
              }
            : { items: [project], currentProjectId: project.id },
      })
    if (path === '/client/storage/usage')
      return route.fulfill({
        json: { usedGb: 0, quotaGb: 10, fileCount: 0, projectCount: 1 },
      })
    if (path.endsWith('/nodes')) {
      const folder = url.searchParams.get('path')
      return route.fulfill({
        json: {
          path: folder ? folder.split('/') : [],
          folders: folder
            ? []
            : [
                {
                  name: '资产',
                  isSystem: true,
                  desc: '图片、音频与参考素材',
                  itemCount: 0,
                },
                {
                  name: '视频',
                  isSystem: true,
                  desc: '生成视频与成片',
                  itemCount: 0,
                },
              ],
          items: [],
        },
      })
    }
    if (path === '/client/tasks')
      return route.fulfill({
        json: {
          ...list([fixtureTask]),
          counts: { 全部: 1, 排队中: 0, 生成中: 0, 已完成: 1, 失败: 0 },
        },
      })
    if (path.startsWith('/client/tasks/') && req.method() === 'GET')
      return route.fulfill({
        json: {
          ...fixtureTask,
          prompt: '清晨的海岸，镜头缓缓向前推进。',
          aspectRatio: '16:9',
          generateAudio: false,
          refundAmount: 0,
          failureReason: '',
          executionWaiting: false,
          deliveryStatus: 'ready',
          downloadUrl: '/api/v1/mock-video',
          createdAt: '2026-11-10T02:00:00Z',
          updatedAt: '2026-11-10T02:01:00Z',
        },
      })
    if (path === '/client/create/catalog')
      return route.fulfill({
        json: {
          modes: [
            {
              id: 'mode_text',
              inputType: 'text',
              name: '文生视频',
              description: '文字创作',
              enabled: true,
            },
            {
              id: 'mode_first_last',
              inputType: 'first_last',
              name: '首尾帧',
              description: '首尾帧生成视频',
              enabled: true,
            },
            {
              id: 'mode_multi',
              inputType: 'multi_image',
              name: '多图参考',
              description: '多图生成视频',
              enabled: true,
            },
          ],
          carriers: [{ id: 'carrier_minimax', name: 'MiniMax' }],
          models: [
            {
              id: 'model_h3',
              carrierId: 'carrier_minimax',
              name: 'H3',
              description: '',
              inputTypes: ['text', 'first_last', 'multi_image'],
            },
          ],
        },
      })
    if (path === '/client/create/options') {
      const firstLast = url.searchParams.get('modeId') === 'mode_first_last'
      return route.fulfill({
        json: {
          durations: [5, 6, 10],
          resolutions: ['480p', '768p'],
          aspectRatios: ['16:9', '9:16', '1:1'],
          supportsGeneratedAudio:
            url.searchParams.get('modeId') === 'mode_multi',
          minImages: firstLast
            ? 2
            : url.searchParams.get('modeId') === 'mode_multi'
              ? 1
              : 0,
          maxImages: firstLast ? 2 : 9,
          maxReferenceAudios: url.searchParams.get('modeId') === 'mode_multi' ? 3 : 0,
          defaultDuration: 6,
          defaultResolution: '768p',
        },
      })
    }
    if (path === '/client/tasks/estimate')
      return route.fulfill({
        json: {
          available: true,
          selection: {
            carrier: { id: 'carrier_minimax', name: 'MiniMax' },
            model: { id: 'model_h3', name: 'H3' },
          },
          billing: {
            basis: 'requested_duration',
            durationSec: 6,
            pricePerSecond: 0.03,
            estimatedTotal: 0.18,
            currency: 'CNY',
          },
        },
      })
    if (path === '/admin/suppliers')
      return route.fulfill({ json: list([supplier]) })
    if (path === '/admin/customers')
      return route.fulfill({ json: list([customer]) })
    if (path === '/admin/redeem-code-issuance' && req.method() === 'GET')
      return route.fulfill({ json: { revision: '0', pending: null, request: null, resolution: null } })
    if (path === '/admin/tasks')
      return route.fulfill({ json: list([fixtureTask]) })
    if (path.startsWith('/admin/tasks/'))
      return route.fulfill({
        json: {
          ...fixtureTask,
          supplierCode: 'autodl',
          pricePerSec: 0.03,
          costPerSec: 0.02,
          createdAt: '2026-11-10T02:00:00Z',
          updatedAt: '2026-11-10T02:01:00Z',
        },
      })
    if (path === '/mock-video')
      return route.fulfill({
        status: 404,
        json: { message: '媒体夹具无实际视频' },
      })
    return route.fulfill({
      status: 501,
      json: {
        code: 'FIXTURE_UNHANDLED',
        message: `测试未覆盖请求：${req.method()} ${path}`,
      },
    })
  })
}

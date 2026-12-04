import { defineConfig } from '@playwright/test'

// Preserve Playwright 1.65's defaults when adding the Windows Chrome workaround.
// Chrome 157's startup autofill checks can count as failed Windows logins:
// https://issues.chromium.org/issues/541310282
const playwrightDisabledFeatures = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'DestroyProfileOnBrowserClose',
  'HttpsUpgrades',
  'HttpsFirstBalancedModeAutoEnable',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'AvoidCorsURLLoaderRestartOnRedirect',
  'TcpPortRandomizationWin',
  'OptimizationHints',
  'NetworkTimeServiceQuerying',
  'AimEnabled',
  'PreconnectToSearch',
  'msForceBrowserSignIn',
  'msEdgeUpdateLaunchServicesPreferredVersion',
]
const windowsChromeDisabledFeatures = [
  ...playwrightDisabledFeatures,
  'AutofillAiWalletPrivatePasses',
  'AutofillAmbientAutofill',
]
const remoteBaseURL = process.env.PLAYWRIGHT_BASE_URL
if (!remoteBaseURL)
  throw new Error('请设置 PLAYWRIGHT_BASE_URL 为107上的测试构建地址；测试不会启动本地服务。')
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: 3,
  retries: 0,
  reporter: 'list',
  outputDir: '../.tmp_finish_107_20261110_b2/test-results',
  snapshotPathTemplate: '{testDir}/snapshots/{projectName}/{arg}{ext}',
  use: {
    baseURL: remoteBaseURL,
    channel: 'chrome',
    launchOptions: {
      ignoreDefaultArgs: [
        '--hide-scrollbars',
        ...(process.platform === 'win32'
          ? [`--disable-features=${playwrightDisabledFeatures.join(',')}`]
          : []),
      ],
      args:
        process.platform === 'win32'
          ? [`--disable-features=${windowsChromeDisabledFeatures.join(',')}`]
          : [],
    },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
    colorScheme: 'light',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } },
    {
      name: 'mobile',
      use: { viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
})

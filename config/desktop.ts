import type { DesktopConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env

const config: DesktopConfig = {
  macos: {
    appName: 'AnalyticsHQ',
    bundleId: 'org.analyticshq.app',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    version: envVars.MACOS_APP_VERSION || '1.0.0',
    buildNumber: envVars.APPLE_BUILD_NUMBER || '10',
    minimumSystemVersion: '13.0',
    category: 'public.app-category.developer-tools',
    url: envVars.ANALYTICSHQ_URL || 'https://analyticshq.org',
    nativeScreens: ['Main', 'Settings', 'MenuBarPopover'],
    nativeScreensDir: 'resources/native/desktop',
    initialScreen: 'Main',
    // MapKit for the live map's Apple Maps mode; without it the host has no Map view.
    maps: true,
    ...(envVars.DESKTOP_DISTRIBUTION === 'app-store' || envVars.MACOS_NATIVE_AGENT === '0'
      ? {}
      : {
      agent: {
        entry: 'app/Desktop/NativeAgent.ts',
        appRoutes: false,
        port: 47903,
      },
    }),
    urlSchemes: ['analyticshq'],
    updates: {
      feedUrl: 'https://analyticshq.org/api/updates',
      publicKeys: {
        main: 'ed25519-public:MCowBQYDK2VwAyEAQPzxnROY85R9HFx3pnYGEFdujKajn3A6uuGH00a-5Jk',
      },
      channel: 'stable',
      disk: 'local',
      checkEveryHours: 12,
    },
    window: { width: 1220, height: 780, minWidth: 920, minHeight: 580, titlebarStyle: 'transparent', trafficLights: [16, 16] },
    icon: 'resources/desktop/icon.png',
    assets: { sidebar: 'resources/desktop/sidebar', 'launch-lockup.png': 'resources/desktop/launch-lockup.png' },
    sandbox: true,
    privacy: {
      tracking: false,
      collectedDataTypes: [],
      accessedApiTypes: [
        {
          type: 'NSPrivacyAccessedAPICategoryUserDefaults',
          reasons: ['CA92.1'],
        },
      ],
    },
  },
  webview: {
    appName: 'AnalyticsHQ',
    appId: 'org.analyticshq.desktop',
    version: '1.0.0',
    description: 'Native privacy-first web analytics, realtime visitors, and Core Web Vitals dashboard for AnalyticsHQ.',
    homepage: 'https://analyticshq.org',
    icon: 'resources/desktop/icon.png',
    window: {
      title: 'AnalyticsHQ',
      width: 1280,
      height: 820,
      titlebarHidden: true,
      arguments: [
        '--frame-autosave', 'analyticshq-main',
        '--persistent-storage',
        '--no-web-chrome-controls',
        '--web-sidebar-material',
        '--web-sidebar-width', '224',
      ],
    },
    agent: {
      entry: 'app/Desktop/Agent.ts',
      views: 'resources/desktop',
    },
    urlSchemes: ['analyticshq'],
    updates: {
      feedUrl: 'https://analyticshq.org/api/updates',
      publicKeys: {
        main: 'ed25519-public:MCowBQYDK2VwAyEAQPzxnROY85R9HFx3pnYGEFdujKajn3A6uuGH00a-5Jk',
      },
      channel: 'stable',
      disk: 'local',
      checkEveryHours: 12,
    },
    macos: {
      bundleId: 'org.analyticshq.desktop',
      minimumSystemVersion: '15.0',
      category: 'public.app-category.developer-tools',
    },
    linux: {
      categories: ['Development', 'Utility'],
    },
  },
}

export default config

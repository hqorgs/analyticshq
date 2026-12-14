import type { MobileConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env
const mobileUrl = (envVars.MOBILE_URL || '').trim() || 'https://analyticshq.org'

const nativeScreens = {
  '/': 'Overview',
  '/realtime': 'Realtime',
  '/sources': 'Sources',
  '/settings': 'Settings',
} as const

const tabs = [
  { id: '/', title: 'Overview', symbol: 'chart.bar.fill' },
  { id: '/realtime', title: 'Realtime', symbol: 'waveform.path.ecg' },
  { id: '/sources', title: 'Audience', symbol: 'globe' },
  { id: '/settings', title: 'Settings', symbol: 'gearshape.fill' },
]

export default {
  ios: {
    appName: 'AnalyticsHQ',
    bundleId: envVars.IOS_BUNDLE_ID || 'org.analyticshq.app',
    version: envVars.IOS_APP_VERSION || '1.0.0',
    buildNumber: envVars.IOS_BUILD_NUMBER || '3',
    deploymentTarget: '16.0',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    testFlightGroups: ['Team'],
    renderer: 'native',
    nativeScreensDir: 'resources/native/mobile',
    nativeScreens,
    tabs,
    url: mobileUrl,
    appearance: 'system',
    darkMode: true,
    backgroundColor: '#f5f5f4',
    backgroundColorDark: '#0a0a0a',
    tintColor: '#2563eb',
    appIcon: 'resources/desktop/icon.png',
    splash: {
      accent: '#2563eb',
      size: 96,
      shape: 'rounded',
    },
    orientations: ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right'],
    urlSchemes: ['analyticshq'],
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
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      clipboard: true,
      deepLinks: true,
    },
  },
  android: {
    appName: 'AnalyticsHQ',
    packageName: envVars.ANDROID_PACKAGE_NAME || 'org.analyticshq.app',
    version: envVars.ANDROID_APP_VERSION || '1.0.0',
    versionCode: Number(envVars.ANDROID_VERSION_CODE || '3') || 3,
    minSdk: 26,
    targetSdk: 35,
    renderer: 'native',
    nativeScreensDir: 'resources/native/mobile',
    nativeScreens,
    tabs,
    url: mobileUrl,
    appearance: 'system',
    darkMode: true,
    backgroundColor: '#f5f5f4',
    backgroundColorDark: '#0a0a0a',
    appIcon: 'resources/desktop/icon.png',
    splash: {
      accent: '#2563eb',
      size: 96,
      shape: 'rounded',
    },
    urlSchemes: ['analyticshq'],
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      clipboard: true,
      deepLinks: true,
    },
  },
} satisfies MobileConfig

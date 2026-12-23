import { compileNativeBundle } from '@stacksjs/stx/native'
import { mountNativeScreen } from '@stacksjs/stx/native/testing'
import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

const entries = {
  Overview: 'resources/native/mobile/Overview.stx',
  Main: 'resources/native/desktop/Main.stx',
}

for (const [screen, file] of Object.entries(entries)) {
  test(`${screen} introduces the app once and respects reduced motion`, async () => {
    const root = resolve(import.meta.dir, '../..')
    const { code } = await compileNativeBundle({
      root,
      screens: { [screen]: resolve(root, file) },
      initialScreen: screen,
      minify: true,
    })
    const platform = screen === 'Main' ? 'macos' as const : 'ios' as const
    const options = { platform, capabilities: ['animation', 'desktop'], native: () => ({}) }
    // Main uses stx's shared NativeLaunchSplash: it holds 1.8s at least and
    // 2.6s at most, then fades. Overview keeps the short intro.
    const dismissMs = screen === 'Main' ? 3200 : 1800
    const app = mountNativeScreen(code, screen, options)
    try {
      await app.waitFor(() => !!app.byTestID('launch-intro'), 'initial wordmark')
      expect(app.byTestID('launch-intro')?.style.position).toBe('absolute')
      await app.waitFor(() => !app.byTestID('launch-intro'), 'intro dismissal', dismissMs)
      app.disappear()
      app.appear()
      await app.settle()
      expect(app.byTestID('launch-intro')).toBeUndefined()
    }
    finally {
      app.unmount()
    }

    const still = mountNativeScreen(code, screen, { ...options, reducedMotion: true })
    try {
      await still.settle()
      if (screen === 'Main') {
        // The shared splash still shows under reduced motion, but starts on
        // its final frame (no wordmark collapse) and fades out quickly.
        await still.waitFor(() => !still.byTestID('launch-intro'), 'reduced-motion dismissal', dismissMs)
      }
      expect(still.byTestID('launch-intro')).toBeUndefined()
    }
    finally {
      still.unmount()
    }
  }, 15000)
}

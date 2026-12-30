import type { DesktopScheme } from '@stacksjs/stx/native/desktop'
import { derived, state } from '@stacksjs/stx'
import { activeScheme, mobileAppearance, onAppearanceChange, selectedLook } from './desktop/appearance'
import { desktopScheme, onDesktopScheme, onMobileAppear } from './desktop-sync'

/**
 * The theme a phone screen draws with. Every tab calls this. Each tab runs as
 * its own bundle, so a theme or appearance chosen on the Settings tab reaches
 * the other tabs when they come back into view. The choice is saved under the
 * same keys the Mac app uses.
 */
export function useMobileTheme() {
  const system = state<DesktopScheme>(desktopScheme())
  const look = state(selectedLook())
  const scheme = derived<DesktopScheme>(() => activeScheme(look().appearanceMode, system()))
  const ui = derived(() => mobileAppearance(scheme(), look()[scheme()]))

  /** Start following system and in-app changes. Returns the cleanup for onMount. */
  function follow(): () => void {
    const stops = [
      onDesktopScheme(next => system.set(next)),
      onAppearanceChange(() => look.set(selectedLook())),
      onMobileAppear(() => {
        system.set(desktopScheme())
        look.set(selectedLook())
      }),
    ]
    return () => stops.forEach(stop => stop())
  }

  return { look, scheme, ui, follow, refreshLook: () => look.set(selectedLook()) }
}

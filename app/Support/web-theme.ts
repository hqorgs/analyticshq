import type { DesktopScheme, DesktopThemeSwatch, RexDesktopPalette } from '@stacksjs/stx/native/desktop'
import { paletteFor, themeOptions, themeSwatches } from '@stacksjs/stx/native/desktop'

/**
 * The Rex theme catalog on the web dashboard (hqorgs/analyticshq#110, ported
 * from hqorgs/loghq#68 and hqorgs/bughq#78).
 *
 * stx ships the 41 Rex palettes (14 light, 27 dark). Every HQ app offers the
 * same catalog and differs only in its default. analyticshq's default is the
 * same pair its macOS app opens with (resources/native/desktop/appearance.ts),
 * and a unit test keeps the two from drifting.
 *
 * The choice lives in two cookies, one per scheme, so the server can theme the
 * very first paint. A page prints `themeStyleTag(cookies)`, and the existing
 * sun/moon toggle still decides which of the two is showing, because the
 * overrides are written under the same app-group selectors config/css.ts
 * uses, so they never reach the marketing or auth pages.
 */
export const THEME_DEFAULTS = { light: 'porcelain-morning', dark: 'abyssal-trench' } as const

export const THEME_COOKIES: Record<DesktopScheme, string> = {
  light: 'analyticshq_theme_light',
  dark: 'analyticshq_theme_dark',
}

/** One year, in seconds. The choice is a preference, not a session. */
export const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

const KNOWN: Record<DesktopScheme, Set<string>> = {
  light: new Set(themeOptions('light').map(o => o.value)),
  dark: new Set(themeOptions('dark').map(o => o.value)),
}

/** True when `id` is a catalog theme for `scheme`. */
export function isThemeId(scheme: DesktopScheme, id: unknown): id is string {
  return typeof id === 'string' && KNOWN[scheme].has(id)
}

/** The theme ids to render, from a cookie map. Anything unknown is the default. */
export function resolveThemeIds(cookies: Record<string, string | undefined> | undefined): Record<DesktopScheme, string> {
  const light = cookies?.[THEME_COOKIES.light]
  const dark = cookies?.[THEME_COOKIES.dark]
  return {
    light: isThemeId('light', light) ? light : THEME_DEFAULTS.light,
    dark: isThemeId('dark', dark) ? dark : THEME_DEFAULTS.dark,
  }
}

/**
 * A palette mapped onto analyticshq's app tokens (config/css.ts APP_LIGHT and
 * APP_DARK). Those are the only colors the dashboard, visitor and account
 * pages read: every utility (`bg-panel`, `border-border`, `text-text-3` ...)
 * and every app rule goes through them, and `--map-land` and the chart colors
 * are derived from them.
 *
 * `--accent-text` is the accent used as small text, so on light themes it is
 * pulled toward the ink until it reads; `--good`, `--bad` and `--warn` are the
 * delta, error and warning colors and take the palette's own.
 */
export function themeTokens(p: RexDesktopPalette): Record<string, string> {
  const dark = p.appearance === 'dark'
  return {
    'color-scheme': p.appearance,
    '--bg': p.terminalBackground,
    '--panel': p.surfaceRaised,
    '--border': p.strokeSubtle,
    '--text': p.content,
    '--text-2': p.contentSecondary,
    // Rex has two text levels; the third sits a step closer to the background.
    '--text-3': `color-mix(in oklab, ${p.contentSecondary} 80%, ${p.terminalBackground})`,
    '--accent': p.accentSolid,
    '--accent-ink': p.accentOnSolid,
    '--accent-text': dark ? p.accentSolid : `color-mix(in oklab, ${p.accentSolid} 70%, ${p.content})`,
    '--bar': `color-mix(in srgb, ${p.accentSolid} ${dark ? 18 : 16}%, transparent)`,
    '--good': p.success,
    '--bad': p.danger,
    '--warn': p.warning,
    '--bg-subtle': `color-mix(in oklab, ${p.content} ${dark ? 4 : 3}%, ${p.terminalBackground})`,
  }
}

function block(selector: string, tokens: Record<string, string>): string {
  const body = Object.entries(tokens).map(([k, v]) => `${k}: ${v};`).join(' ')
  return `${selector} { ${body} }`
}

/** config/css.ts `APP`: only pages under the app layout carry this meta. */
const APP = 'html:has(meta[name="stx-layout-group"][content="app"])'

/**
 * The stylesheet for one light/dark pair, written under the same four
 * app-group selectors as config/css.ts `TOKENS`. It is unlayered and the base
 * tokens sit in a preflight layer, so it wins without a specificity fight,
 * and the APP scope keeps it off the auth and marketing pages even if the
 * router carries the tag across a navigation.
 */
export function themeCss(ids: Record<DesktopScheme, string>): string {
  const light = themeTokens(paletteFor('light', ids.light, THEME_DEFAULTS))
  const dark = themeTokens(paletteFor('dark', ids.dark, THEME_DEFAULTS))
  return [
    block(APP, light),
    `@media (prefers-color-scheme: dark) { ${block(APP, dark)} }`,
    block(`${APP}[data-theme="dark"]`, dark),
    block(`${APP}[data-theme="light"]`, light),
  ].join('\n')
}

export interface ThemeHead {
  meta: { 'name': string, 'content': string, 'media'?: string, 'data-stx-theme-meta': '1' }[]
}

/**
 * The `useHead()` part: a `theme-color` per scheme, so a phone's browser bar
 * matches the theme.
 *
 * stx prints its own `color-scheme` and `theme-color` metas (white and black)
 * unless the page already has one marked `data-stx-theme-meta`, and the first
 * match wins, so ours carry that mark and replace the whole set, including
 * the `color-scheme` one, which keeps its value.
 *
 * The token overrides do NOT go through useHead. Its `style` entries never
 * reach the page in this stx: the metas from the same call render and the
 * style is dropped without a word (found in hqorgs/loghq#68). A page prints
 * `themeStyleTag()` raw instead, and stx lifts that tag into the head.
 */
export function themeHead(cookies: Record<string, string | undefined> | undefined): ThemeHead {
  const ids = resolveThemeIds(cookies)
  return {
    meta: [
      { 'name': 'color-scheme', 'content': 'dark light', 'data-stx-theme-meta': '1' },
      { 'name': 'theme-color', 'content': paletteFor('light', ids.light, THEME_DEFAULTS).backgroundHex, 'media': '(prefers-color-scheme: light)', 'data-stx-theme-meta': '1' },
      { 'name': 'theme-color', 'content': paletteFor('dark', ids.dark, THEME_DEFAULTS).backgroundHex, 'media': '(prefers-color-scheme: dark)', 'data-stx-theme-meta': '1' },
    ],
  }
}

/** The token overrides as a <style> tag, for a page to print with {!! !!}. */
export function themeStyleTag(cookies: Record<string, string | undefined> | undefined): string {
  return `<style data-analyticshq-theme>${themeCss(resolveThemeIds(cookies))}</style>`
}

export interface ThemeCard {
  id: string
  name: string
  scheme: DesktopScheme
  isDefault: boolean
  isOn: boolean
  /** Precomputed for the template, which should not branch inside attributes. */
  cls: string
  pressed: 'true' | 'false'
  /** Inline custom properties for the swatch: background, ink, accent, three ANSI hues. */
  style: string
}

/** The picker's cards for one scheme, the default first. */
export function themeCards(scheme: DesktopScheme, selected: string): ThemeCard[] {
  return themeSwatches(scheme, THEME_DEFAULTS).map((s: DesktopThemeSwatch) => {
    const accent = s.accentSolid
    return {
      id: s.id,
      name: s.name,
      scheme,
      isDefault: s.isDefault,
      isOn: s.id === selected,
      cls: s.id === selected ? 'theme-card is-on' : 'theme-card',
      pressed: s.id === selected ? 'true' : 'false',
      style: `--sw-bg: ${s.backgroundHex}; --sw-ink: ${s.foregroundHex}; --sw-accent: ${accent}; --sw-a: ${s.ansi[1] ?? accent}; --sw-b: ${s.ansi[2] ?? accent}; --sw-c: ${s.ansi[4] ?? accent};`,
    }
  })
}

/** The Set-Cookie value that stores `id` for `scheme`. */
export function themeCookie(scheme: DesktopScheme, id: string, secure: boolean): string {
  return `${THEME_COOKIES[scheme]}=${encodeURIComponent(id)}; path=/; max-age=${THEME_COOKIE_MAX_AGE}; samesite=lax${secure ? '; secure' : ''}`
}

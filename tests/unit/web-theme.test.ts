import { describe, expect, it } from 'bun:test'
import { paletteFor, themeOptions } from '@stacksjs/stx/native/desktop'
import {
  isThemeId,
  resolveThemeIds,
  THEME_COOKIES,
  THEME_DEFAULTS,
  themeCards,
  themeCookie,
  themeCss,
  themeHead,
  themeStyleTag,
  themeTokens,
} from '../../app/Support/web-theme'
import { defaultThemes } from '../../resources/native/desktop/appearance'

// The app-group tokens config/css.ts APP_LIGHT / APP_DARK declare (fonts
// aside) plus --bg-subtle, which the dashboard map reads. A palette that left
// one out would let the base emerald show through under a Rex theme.
const TOKENS = [
  'color-scheme',
  '--bg',
  '--panel',
  '--border',
  '--text',
  '--text-2',
  '--text-3',
  '--accent',
  '--accent-ink',
  '--accent-text',
  '--bar',
  '--good',
  '--bad',
  '--warn',
  '--bg-subtle',
]

const APP = 'html:has(meta[name="stx-layout-group"][content="app"])'

describe('web Rex theme catalog (analyticshq#110)', () => {
  it('opens on the same pair as the macOS app', () => {
    expect(defaultThemes.light).toBe(THEME_DEFAULTS.light)
    expect(defaultThemes.dark).toBe(THEME_DEFAULTS.dark)
    expect(THEME_DEFAULTS.light).toBe('porcelain-morning')
    expect(THEME_DEFAULTS.dark).toBe('abyssal-trench')
  })

  it('offers the whole catalog: 14 light and 27 dark', () => {
    expect(themeCards('light', THEME_DEFAULTS.light)).toHaveLength(14)
    expect(themeCards('dark', THEME_DEFAULTS.dark)).toHaveLength(27)
  })

  it('maps every theme onto every token, with no empty values', () => {
    for (const scheme of ['light', 'dark'] as const) {
      for (const { value } of themeOptions(scheme)) {
        const tokens = themeTokens(paletteFor(scheme, value))
        expect(Object.keys(tokens).sort()).toEqual([...TOKENS].sort())
        for (const v of Object.values(tokens))
          expect(v.trim().length).toBeGreaterThan(0)
        expect(tokens['color-scheme']).toBe(scheme)
      }
    }
  })

  it('falls back to the defaults for missing or tampered cookies', () => {
    expect(resolveThemeIds(undefined)).toEqual(THEME_DEFAULTS)
    expect(resolveThemeIds({})).toEqual(THEME_DEFAULTS)
    expect(resolveThemeIds({
      [THEME_COOKIES.light]: '</style><script>',
      [THEME_COOKIES.dark]: 'porcelain-morning', // a light id in the dark slot
    })).toEqual(THEME_DEFAULTS)
  })

  it('honours a valid choice per scheme', () => {
    expect(resolveThemeIds({ [THEME_COOKIES.light]: 'buttercream-diner', [THEME_COOKIES.dark]: 'oxblood-library' }))
      .toEqual({ light: 'buttercream-diner', dark: 'oxblood-library' })
  })

  it('only accepts catalog ids for the right scheme', () => {
    expect(isThemeId('light', 'porcelain-morning')).toBe(true)
    expect(isThemeId('dark', 'porcelain-morning')).toBe(false)
    expect(isThemeId('dark', 'abyssal-trench')).toBe(true)
    expect(isThemeId('dark', undefined)).toBe(false)
  })

  it('writes the overrides under the app-group selectors only', () => {
    const css = themeCss(THEME_DEFAULTS)
    expect(css).toContain(`${APP} { color-scheme: light;`)
    expect(css).toContain(`@media (prefers-color-scheme: dark) { ${APP} { color-scheme: dark;`)
    expect(css).toContain(`${APP}[data-theme="dark"] { color-scheme: dark;`)
    expect(css).toContain(`${APP}[data-theme="light"] { color-scheme: light;`)
    // Never a bare :root, which would repaint the auth and marketing pages too.
    expect(css).not.toContain(':root')
    // Nothing a cookie controls reaches the stylesheet unvalidated.
    expect(themeStyleTag({ [THEME_COOKIES.light]: '</style><script>alert(1)</script>' })).not.toContain('<script>')
  })

  it('gives the browser bar a colour per scheme', () => {
    const { meta } = themeHead({ [THEME_COOKIES.dark]: 'oxblood-library' })
    expect(meta.map(m => m.media)).toEqual([undefined, '(prefers-color-scheme: light)', '(prefers-color-scheme: dark)'])
    // Marked, so stx leaves out its own white and black pair (site-builder/theme.js).
    expect(meta.every(m => m['data-stx-theme-meta'] === '1')).toBe(true)
    expect(meta[0]).toMatchObject({ name: 'color-scheme', content: 'dark light' })
    expect(meta[2].content).toBe(paletteFor('dark', 'oxblood-library').backgroundHex)
  })

  it('marks the current choice and the default card', () => {
    const cards = themeCards('dark', 'oxblood-library')
    expect(cards[0]).toMatchObject({ id: THEME_DEFAULTS.dark, isDefault: true, isOn: false, cls: 'theme-card', pressed: 'false' })
    expect(cards.filter(c => c.isOn).map(c => c.id)).toEqual(['oxblood-library'])
    expect(cards.find(c => c.isOn)).toMatchObject({ cls: 'theme-card is-on', pressed: 'true' })
  })

  it('stores the choice for a year, secure only over https', () => {
    expect(themeCookie('dark', 'abyssal-trench', false))
      .toBe('analyticshq_theme_dark=abyssal-trench; path=/; max-age=31536000; samesite=lax')
    expect(themeCookie('light', 'buttercream-diner', true)).toEndWith('; samesite=lax; secure')
  })
})

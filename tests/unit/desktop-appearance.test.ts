import { describe, expect, it } from 'bun:test'
import { defaultThemes, desktopTheme, paletteFor, themeOptions } from '../../resources/native/desktop/appearance'

describe('AnalyticsHQ native desktop appearance', () => {
  it('provides all 41 Rex themes (14 light, 27 dark) with Display P3 chrome', () => {
    const light = themeOptions('light')
    const dark = themeOptions('dark')
    expect(light).toHaveLength(14)
    expect(dark).toHaveLength(27)
    expect(new Set([...light, ...dark].map(o => o.value)).size).toBe(41)
    for (const scheme of ['light', 'dark'] as const) {
      for (const option of themeOptions(scheme)) {
        const theme = desktopTheme(scheme, option.value)
        expect(theme.id).toBe(option.value)
        expect(theme.appearance).toBe(scheme)
        expect(theme.canvas.backgroundColor).toMatch(/^color\(display-p3 /)
        expect(theme.pane.backgroundColor).toMatch(/^color\(display-p3 /)
        expect(theme.plain.boxShadow).toEqual([])
      }
    }
  })

  it('defaults to AnalyticsHQ distinct Porcelain Morning / Abyssal Trench pair', () => {
    expect(defaultThemes).toEqual({ light: 'porcelain-morning', dark: 'abyssal-trench' })
    expect(paletteFor('light', null).id).toBe('porcelain-morning')
    expect(paletteFor('dark', 'missing').id).toBe('abyssal-trench')
    expect(paletteFor('light', 'abyssal-trench').id).toBe('porcelain-morning')
    expect(paletteFor('dark', 'porcelain-morning').id).toBe('abyssal-trench')
  })
})

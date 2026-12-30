import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  activeScheme,
  chooseAppearanceMode,
  chooseTheme,
  contrastRatio,
  defaultThemes,
  mobileAppearance,
  onAppearanceChange,
  readableOn,
  selectedLook,
  themeSwatches,
} from '../../resources/native/desktop/appearance'

const SCHEMES = ['light', 'dark'] as const

// The continent colours the Audience screens draw from (analytics-client REGION_COLORS).
const REGION_COLORS = ['#4f46e5', '#2563eb', '#0d9488', '#10b981', '#0284c7', '#d97706', '#64748b']

type Store = Map<string, string>
type FakeCraft = { storage: { getSync: (k: string) => string | null, setSync: (k: string, v: string) => void }, app: { setAppearance: (v: string) => Promise<void> } }

let store: Store
let hostAppearance: string[]

function installCraft(): void {
  const craft: FakeCraft = {
    storage: {
      getSync: key => store.get(key) ?? null,
      setSync: (key, value) => { store.set(key, value) },
    },
    app: { setAppearance: async (value) => { hostAppearance.push(value) } },
  }
  ;(globalThis as { craft?: unknown }).craft = craft
}

function channels(color: string): number[] {
  const m = /display-p3\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(color)
  if (m)
    return [Number(m[1]), Number(m[2]), Number(m[3])]
  const h = color.replace('#', '')
  return [0, 2, 4].map(i => Number.parseInt(h.slice(i, i + 2), 16) / 255)
}

function distance(a: string, b: string): number {
  const x = channels(a)
  const y = channels(b)
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])
}

beforeEach(() => {
  store = new Map()
  hostAppearance = []
  installCraft()
})

afterEach(() => {
  delete (globalThis as { craft?: unknown }).craft
})

describe('AnalyticsHQ phone theme', () => {
  it('opens on the shared default pair with System appearance', () => {
    const look = selectedLook()
    expect(look.appearanceMode).toBe('system')
    expect(look.light).toBe(defaultThemes.light)
    expect(look.dark).toBe(defaultThemes.dark)
    expect(mobileAppearance('light').id).toBe('porcelain-morning')
    expect(mobileAppearance('dark').id).toBe('abyssal-trench')
  })

  it('follows the system unless Light or Dark is pinned', () => {
    expect(activeScheme('system', 'dark')).toBe('dark')
    expect(activeScheme('system', 'light')).toBe('light')
    expect(activeScheme('light', 'dark')).toBe('light')
    expect(activeScheme('dark', 'light')).toBe('dark')
  })

  it('switches themes, tells the screens, and hands the mode to the iOS host', () => {
    let heard = 0
    const stop = onAppearanceChange(() => heard++)
    chooseTheme('dark', 'basalt-shore')
    chooseTheme('light', 'coastal-linen')
    chooseAppearanceMode('dark')
    stop()
    chooseTheme('dark', 'cathode-amber')

    expect(heard).toBe(3)
    expect(hostAppearance).toEqual(['dark'])
    const look = selectedLook()
    expect(look).toMatchObject({ appearanceMode: 'dark', light: 'coastal-linen', dark: 'cathode-amber' })
    expect(mobileAppearance(activeScheme(look.appearanceMode, 'light'), look.dark).name).toBe('Cathode Amber')
  })

  it('keeps the choice across a relaunch, under the keys the Mac app reads', async () => {
    chooseTheme('dark', 'whitby-bay')
    chooseAppearanceMode('light')
    const saved = new Map(store)
    expect([...saved.keys()].every(key => key.startsWith('analyticshq'))).toBe(true)

    // A fresh module instance reading the same storage stands in for a relaunch.
    const relaunched = await import(`../../resources/native/desktop/appearance.ts?relaunch=${Date.now()}`)
    expect(relaunched.selectedLook()).toMatchObject({ appearanceMode: 'light', dark: 'whitby-bay' })
  })

  it('falls back to the default for an unknown saved theme', () => {
    store.set('analyticshq.theme.dark', 'not-a-theme')
    expect(mobileAppearance('dark', 'not-a-theme').id).toBe('abyssal-trench')
  })

  describe('legibility across all 41 Rex palettes', () => {
    const all = SCHEMES.flatMap(scheme => themeSwatches(scheme).map(sw => ({ scheme, id: sw.id, ui: mobileAppearance(scheme, sw.id) })))

    it('covers 14 light and 27 dark themes', () => {
      expect(all.filter(t => t.scheme === 'light')).toHaveLength(14)
      expect(all.filter(t => t.scheme === 'dark')).toHaveLength(27)
    })

    it('keeps body and secondary text at 4.5:1 on cards', () => {
      for (const { id, ui } of all) {
        const card = ui.chart.surface
        expect({ id, text: contrastRatio(ui.text.color, card) >= 4.5 }).toEqual({ id, text: true })
        expect({ id, secondary: contrastRatio(ui.secondary.color, card) >= 4.5 }).toEqual({ id, secondary: true })
      }
    })

    it('keeps status text (deltas, ratings, alerts) at 4.5:1 on cards', () => {
      for (const { id, ui } of all) {
        for (const [name, color] of Object.entries({ good: ui.good.color, caution: ui.caution.color, alert: ui.alert.color }))
          expect({ id, name, ok: contrastRatio(color, ui.chart.surface) >= 4.5 }).toEqual({ id, name, ok: true })
      }
    })

    it('keeps every chart series at 3:1 against the card', () => {
      for (const { id, ui } of all) {
        const { views, visitors, compare, annotation, surface } = ui.chart
        for (const [name, color] of Object.entries({ views, visitors, compare, annotation }))
          expect({ id, name, ok: contrastRatio(color, surface) >= 3 }).toEqual({ id, name, ok: true })
      }
    })

    it('draws page views and visitors in different colours', () => {
      for (const { id, ui } of all) {
        // Silver Point is a greyscale theme: its series differ in lightness,
        // and the area fill against the thinner line tells them apart. Juniper
        // Smoke and Misty Forest are muted greens whose palette holds nothing
        // further than about 0.21 from the accent; the rest clear 0.3.
        const min = id.startsWith('silver-point') ? 0.05 : 0.2
        expect({ id, apart: distance(ui.chart.views, ui.chart.visitors) >= min }).toEqual({ id, apart: true })
      }
    })

    it('lifts every continent colour to 3:1 on the geography card', () => {
      for (const { id, ui } of all) {
        for (const color of REGION_COLORS)
          expect({ id, color, ok: contrastRatio(ui.series(color), ui.chart.surface) >= 3 }).toEqual({ id, color, ok: true })
      }
    })
  })

  it('leaves a colour alone when it already reads, and lifts it when it does not', () => {
    expect(readableOn('#000000', '#ffffff', '#000000')).toBe('#000000')
    const lifted = readableOn('#f0f0f0', '#ffffff', '#111111')
    expect(contrastRatio(lifted, '#ffffff')).toBeGreaterThanOrEqual(3)
  })
})

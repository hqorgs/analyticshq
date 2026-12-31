import type {
  DesktopAppearanceMode,
  DesktopScheme,
  DesktopShortcutHintMode,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
} from '@stacksjs/stx/native/desktop'
import {
  createDesktopAppearance,
  sidebarIconColor,
  sidebarIconScreenStyle as stxSidebarIconScreenStyle,
  sidebarIconTile as stxSidebarIconTile,
} from '@stacksjs/stx/native/desktop'
import { desktopScheme, notifyOtherWindows, readCraftStorage, writeCraftStorage } from '../desktop-sync'

export type Scheme = DesktopScheme

const BRAND_TINT_HEX = '#0f766e'
const DEFAULT_LIGHT_ID = 'porcelain-morning'
const DEFAULT_DARK_ID = 'abyssal-trench'

const appearance = createDesktopAppearance({
  storagePrefix: 'analyticshq',
  defaults: { light: DEFAULT_LIGHT_ID, dark: DEFAULT_DARK_ID },
  readStorage: readCraftStorage,
  writeStorage: writeCraftStorage,
  notifyOtherWindows,
})

export const defaultThemes = appearance.defaults
export const paletteFor = appearance.paletteFor
export const themeOptions = appearance.themeOptions
export const themeSwatches = appearance.themeSwatches
export const selectedTheme = appearance.selectedTheme
export const selectTheme = appearance.selectTheme
export const desktopTheme = appearance.desktopTheme
export const desktopThemeCss = appearance.cssVariables
/** Build the theme catalog ahead of time, so the first Settings or theme switch is instant. */
export const warmThemes = appearance.warm

export const interfaceOptions = appearance.interfaceOptions
export const sidebarIconModeOptions = appearance.sidebarIconModeOptions
export const selectedSidebarIconMode = appearance.selectedSidebarIconMode
export const selectSidebarIconMode = appearance.selectSidebarIconMode
export const selectedAppearanceMode = appearance.selectedAppearanceMode
export const selectAppearanceMode = appearance.selectAppearanceMode
export const selectedExtendedPalette = appearance.selectedExtendedPalette
export const selectExtendedPalette = appearance.selectExtendedPalette
export const selectedShortcutHintMode = appearance.selectedShortcutHintMode
export const selectShortcutHintMode = appearance.selectShortcutHintMode
export const selectedTintWindow = appearance.selectedTintWindow
export const selectTintWindow = appearance.selectTintWindow
export const selectedCompactSidebar = appearance.selectedCompactSidebar
export const selectCompactSidebar = appearance.selectCompactSidebar
export const selectedSidebarPosition = appearance.selectedSidebarPosition
export const selectSidebarPosition = appearance.selectSidebarPosition
export const sidebarIconUri = appearance.sidebarIconUri
/** Every saved appearance choice at once: mode, light theme, dark theme. */
export const selectedLook = appearance.look

export type {
  DesktopAppearanceMode,
  DesktopShortcutHintMode,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
}

export const SIDEBAR_ICON_PATHS: Readonly<Record<string, string>> = {
  "audience": "M20 9a8 8 0 1 0 0 16 8 8 0 1 0 0-16z M12 17h16 M20 9c2.5 2.3 3.5 5 3.5 8s-1 5.7-3.5 8c-2.5-2.3-3.5-5-3.5-8s1-5.7 3.5-8z",
  "overview": "M11 23h18 M12 20l5-5 4 3 6-7 M24 11h3v3",
  "pages": "M14 9h8l4 4v12H14z M22 9v4h4 M17 17h6 M17 21h4",
  "portfolio": "M12 10h6v5h-6z M22 10h6v5h-6z M12 19h6v5h-6z M22 19h6v5h-6z",
  "realtime": "M10 18h5l3-9 4 16 3-10 2 3h3",
  "vitals": "M13 23a9 9 0 1 1 14 0 M20 11v1 M13 17h1 M26 17h1 M20 19l4-6 M21 19a1 1 0 1 1-2 0 1 1 0 1 1 2 0"
}

export function sidebarIcon(
  id: string,
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): string {
  const path = SIDEBAR_ICON_PATHS[id]
  return path
    ? appearance.sidebarIconUri(path, scheme, themeId, { mode, active })
    : `bundle://sidebar/${id}.svg`
}

export function sidebarIconPath(id: string): string {
  return SIDEBAR_ICON_PATHS[id] ?? ''
}

export function sidebarIconScreenStyle(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): Record<string, unknown> {
  const resolvedMode = mode ?? appearance.selectedSidebarIconMode()
  const palette = appearance.paletteFor(scheme, themeId)
  const isDefault = palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID
  return stxSidebarIconScreenStyle(scheme, palette, {
    mode: resolvedMode,
    active,
    tintHex: resolvedMode === 'theme' && isDefault ? BRAND_TINT_HEX : undefined,
  })
}

/**
 * One flat tile behind each sidebar glyph: the screen's own colour with no
 * bezel, border or bevel, so the glyph gets the whole tile instead of an
 * 11px corner of a framed screen.
 */
export function sidebarIconTileStyle(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): Record<string, unknown> {
  const screen = sidebarIconScreenStyle(scheme, themeId, mode, active)
  return { backgroundColor: screen.gradientVia ?? screen.gradientFrom }
}

export function sidebarIconStroke(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  _active = false,
): string {
  const resolvedMode = mode ?? appearance.selectedSidebarIconMode()
  if (resolvedMode === 'rex-green')
    return '#a3efa1'
  if (resolvedMode === 'monochrome')
    return '#f1f5f9'
  const palette = appearance.paletteFor(scheme, themeId)
  if (palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID)
    return '#ffffff'
  return sidebarIconColor(palette, resolvedMode)
}

export function sidebarIconTile(scheme: DesktopScheme, themeId?: string): string {
  const resolvedMode = appearance.selectedSidebarIconMode()
  if (resolvedMode === 'rex-green' || resolvedMode === 'monochrome')
    return '#3b3e45'
  const palette = themeId ? appearance.paletteFor(scheme, themeId) : undefined
  if (palette && (palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID))
    return BRAND_TINT_HEX
  return stxSidebarIconTile(scheme, palette)
}

/**
 * The scheme a screen should draw: the saved Light or Dark choice when the
 * person pinned one in Settings, otherwise what the system reports.
 */
export function activeScheme(mode: DesktopAppearanceMode, system: DesktopScheme = desktopScheme()): DesktopScheme {
  return mode === 'light' || mode === 'dark' ? mode : system
}

const appearanceListeners = new Set<() => void>()

/**
 * Listen for theme or appearance changes made in this process. A phone tab
 * hears the choices made in its own bundle here; the others read the saved
 * look again when they come back into view.
 */
export function onAppearanceChange(listener: () => void): () => void {
  appearanceListeners.add(listener)
  return () => appearanceListeners.delete(listener)
}

function emitAppearanceChange(): void {
  for (const listener of appearanceListeners) {
    try {
      listener()
    }
    catch {}
  }
}

/** Save a theme for one scheme, under the keys the Mac app reads, and tell this bundle's screens. */
export function chooseTheme(scheme: DesktopScheme, id: string): string {
  const saved = appearance.selectTheme(scheme, id)
  emitAppearanceChange()
  return saved
}

/** Save System, Light or Dark, under the key the Mac app reads, and tell this bundle's screens. */
export function chooseAppearanceMode(mode: DesktopAppearanceMode): DesktopAppearanceMode {
  // stx also pins the phone host (tab bar, sheets) to this choice.
  const saved = appearance.selectAppearanceMode(mode)
  emitAppearanceChange()
  return saved
}

interface Rgb { p3: boolean, r: number, g: number, b: number }

/** Read a Rex token: `color(display-p3 r g b)`, `#rrggbb` or `rgb(r, g, b)`. Channels 0 to 1. */
function parseColor(color: string): Rgb {
  const p3 = /color\(display-p3\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i.exec(color)
  if (p3)
    return { p3: true, r: Number(p3[1]), g: Number(p3[2]), b: Number(p3[3]) }
  const rgb = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(color)
  if (rgb)
    return { p3: false, r: Number(rgb[1]) / 255, g: Number(rgb[2]) / 255, b: Number(rgb[3]) / 255 }
  const h = color.replace('#', '')
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h.slice(0, 6)
  const [r, g, b] = [0, 2, 4].map(i => (Number.parseInt(full.slice(i, i + 2), 16) || 0) / 255)
  return { p3: false, r, g, b }
}

/** Relative luminance (WCAG). Display P3 and sRGB share the transfer curve, not the primaries. */
function luminance(color: string): number {
  const c = parseColor(color)
  const [r, g, b] = [c.r, c.g, c.b].map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return c.p3
    ? 0.2289746 * r + 0.6917385 * g + 0.0792869 * b
    : 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio between two opaque colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Mix two colours of the same space; Rex tokens are all Display P3. */
function mixColor(a: string, b: string, t: number): string {
  const x = parseColor(a)
  const y = parseColor(b)
  const [r, g, bl] = (['r', 'g', 'b'] as const).map(k => x[k] + (y[k] - x[k]) * t)
  if (x.p3)
    return `color(display-p3 ${r.toFixed(6)} ${g.toFixed(6)} ${bl.toFixed(6)})`
  return `#${[r, g, bl].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`
}

/**
 * A series colour that holds `min` contrast against `surface`: the theme's
 * own colour where it already does, otherwise the smallest step toward the
 * text colour that gets there. A few Rex palettes have a pale accent or
 * success that would vanish into a light card.
 */
export function readableOn(color: string, surface: string, toward: string, min = 3): string {
  if (contrastRatio(color, surface) >= min)
    return color
  for (let step = 1; step <= 20; step++) {
    const next = mixColor(color, toward, step / 20)
    if (contrastRatio(next, surface) >= min)
      return next
  }
  return toward
}

/** How far apart two colours sit, channel by channel (0 to about 1.7). */
function colorDistance(a: string, b: string): number {
  const x = parseColor(a)
  const y = parseColor(b)
  return Math.hypot(x.r - y.r, x.g - y.g, x.b - y.b)
}

/**
 * The phone's surfaces and chart colours, taken from the same Rex theme as the
 * Mac app. Key names follow stx's MobileAppearanceTheme (stx 0.2.1103), so the
 * phone can move to the shared helper once it ships. Every colour a phone
 * screen draws comes from here, so a given theme looks the same on both
 * devices.
 */
export function mobileAppearance(scheme: DesktopScheme, id?: string | null) {
  const rex = appearance.desktopTheme(scheme, id ?? appearance.selectedTheme(scheme))
  const card = rex.paneBackground || rex.surfaceRaised
  const series = (color: string) => readableOn(color, card, rex.content)
  const views = series(rex.accentSolid)
  // Visitors draws in the success colour unless it sits too close to the
  // accent (a teal accent beside a green success, as in Abyssal Trench). Then
  // it takes the theme's terminal blue, magenta, cyan or yellow, whichever
  // stands apart first, or failing that the one furthest away. Red is left
  // out: it reads as a drop.
  const candidates = [rex.success, rex.ansi[4], rex.ansi[5], rex.ansi[6], rex.ansi[3]]
    .filter((color): color is string => Boolean(color))
    .map(series)
  const visitors = candidates.find(color => colorDistance(color, views) >= 0.3)
    ?? candidates.reduce((best, color) => colorDistance(color, views) > colorDistance(best, views) ? color : best)
  return {
    id: rex.id,
    name: rex.name,
    scheme,
    dark: scheme === 'dark',
    canvas: { backgroundColor: rex.terminalBackground },
    // The pane colour rather than the raised one: secondary text on the raised
    // surface falls just under 4.5:1 in a few dark palettes.
    card: { backgroundColor: card, borderColor: rex.strokeSubtle },
    subtle: { backgroundColor: rex.surfaceSubtle },
    field: { backgroundColor: rex.surfaceSubtle, borderColor: rex.strokeSubtle, color: rex.content },
    chip: { backgroundColor: rex.surfaceSubtle, borderColor: rex.strokeSubtle },
    chipSelected: { backgroundColor: rex.accentSolid, borderColor: rex.accentSolid },
    primary: { backgroundColor: rex.accentSolid, borderColor: rex.accentSolid },
    onPrimary: { color: rex.accentOnSolid },
    text: { color: rex.content },
    secondary: { color: rex.contentSecondary },
    line: { borderColor: rex.strokeSubtle },
    hairline: rex.strokeSubtle,
    link: { color: series(rex.accent) },
    successTint: rex.successTint,
    dangerTint: rex.dangerTint,
    warningTint: rex.warningTint,
    infoTint: rex.infoTint,
    good: { color: readableOn(rex.success, card, rex.content, 4.5) },
    caution: { color: readableOn(rex.warning, card, rex.content, 4.5) },
    alert: { color: readableOn(rex.danger, card, rex.content, 4.5) },
    dotSuccess: { backgroundColor: rex.success },
    dotMuted: { backgroundColor: rex.contentSecondary },
    /** Any fixed colour (a continent, a brand) lifted to 3:1 against the card. */
    series,
    /** Chart strokes and fills, each at least 3:1 against the card it sits on. */
    chart: {
      views,
      visitors,
      // The previous period reads as muted, and `info` equals the accent or
      // success colour in several palettes, so it takes the secondary text colour.
      compare: series(rex.contentSecondary),
      annotation: series(rex.warning),
      grid: rex.strokeSubtle,
      axis: rex.contentSecondary,
      surface: card,
    },
  }
}

export type MobileAppearance = ReturnType<typeof mobileAppearance>

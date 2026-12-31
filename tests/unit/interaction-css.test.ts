/**
 * The interaction contract: every link and control eases between states over
 * 150ms ease-in-out, buttons answer a hover with more than a border swap, and
 * nothing moves for someone who asked for reduced motion.
 *
 * This file reads the stylesheets as written and expands the link shortcuts
 * through the installed engine. scripts/validate-interactions.ts is the other
 * half: it loads the build in Chrome and measures what each control actually
 * computes on hover and focus, light and dark.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'
import theme from '../../config/css'
import { HOME_CSS } from '../../resources/data/home-css'
import { INTERACTION_CSS, INTERACTION_SHORTCUTS, INTERACTIVE } from '../../resources/data/interaction-css'
// The installed STX package does not export these subpaths by bare specifier.
import { loadCssEngine } from '../../node_modules/@stacksjs/stx/dist/dev-server/ts-css.js'
import { mergeCssConfig } from '../../node_modules/@stacksjs/stx/dist/ts-css-config.js'

const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
const preflights = (): string[] => ((theme as { preflights?: { getCSS: () => string }[] }).preflights ?? []).map(entry => entry.getCSS())
const marketing = () => preflights().find(css => css.includes('content="marketing"')) ?? ''

/** The body of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const flatCss = flat(css)
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[{};]|\\*/) ?${escaped} \\{([^}]*)\\}`).exec(flatCss)
  return match ? match[1] : ''
}

/** Every `@media (prefers-reduced-motion: no-preference) { ... }` body, joined. */
function motionBlocks(css: string): string {
  const out: string[] = []
  const flatCss = flat(css)
  let at = flatCss.indexOf('@media (prefers-reduced-motion: no-preference)')
  while (at >= 0) {
    let depth = 0
    let i = flatCss.indexOf('{', at)
    const start = i
    for (; i < flatCss.length; i++) {
      if (flatCss[i] === '{') depth++
      else if (flatCss[i] === '}' && --depth === 0) break
    }
    out.push(flatCss.slice(start, i))
    at = flatCss.indexOf('@media (prefers-reduced-motion: no-preference)', i)
  }
  return out.join(' ')
}

async function generate(markup: string): Promise<string> {
  const engine = await loadCssEngine()
  if (!engine?.extractClasses)
    throw new Error('The installed STX CSS engine is required')
  const merged = mergeCssConfig(engine.defaultConfig || engine.config, theme)
  const generator = new engine.CSSGenerator(merged.config)
  for (const name of [...engine.extractClasses(markup)])
    generator.generate(name)
  return flat(generator.toCSS(false, false))
}

describe('the shared interaction layer', () => {
  test('is registered as a preflight, ahead of the sheets that refine it', () => {
    const list = preflights()
    const at = list.indexOf(INTERACTION_CSS)
    expect(at).toBeGreaterThanOrEqual(0)
    expect(at).toBeLessThan(list.indexOf(marketing()))
    expect(at).toBeLessThan(list.indexOf(HOME_CSS))
  })

  test('declares the shared 150ms ease-in-out token', () => {
    expect(flat(INTERACTION_CSS)).toContain('html { --t-interactive: 150ms ease-in-out; }')
  })

  test('eases every paint property on every control, at zero specificity', () => {
    const body = rule(INTERACTION_CSS, `:where(${INTERACTIVE})`)
    for (const prop of ['color', 'background-color', 'border-color', 'opacity', 'box-shadow', 'text-decoration-color', 'translate', 'scale'])
      expect(body).toContain(prop)
    expect(body).toContain('transition-duration: 150ms')
    expect(body).toContain('transition-timing-function: ease-in-out')
    // Layout properties never animate.
    for (const prop of ['width', 'height', 'margin', 'padding', 'top', 'left'])
      expect(body).not.toMatch(new RegExp(`[ ,:]${prop}[,;]`))
  })

  test('draws a focus ring wherever a rule has not drawn its own', () => {
    expect(flat(INTERACTION_CSS)).toContain(`:where(${INTERACTIVE}, input, select, textarea):focus-visible { outline: 2px solid var(--focus-ring, var(--accent, currentColor)); outline-offset: 2px; }`)
  })

  test('keeps a disabled control still under the pointer', () => {
    const css = flat(INTERACTION_CSS)
    expect(css).toContain(':is(:disabled, [aria-disabled="true"]) { cursor: not-allowed; }')
    expect(css).toContain(':is(:disabled, [aria-disabled="true"]):is(:hover, :active) { translate: none !important; scale: none !important; filter: none !important; }')
  })

  test('moves nothing outside a no-preference block, and narrows to fades under reduce', () => {
    const css = flat(INTERACTION_CSS)
    const moves = (css.match(/translate: (?!none)[^;]+;/g) ?? []).length
    const gated = (motionBlocks(INTERACTION_CSS).match(/translate: (?!none)[^;]+;/g) ?? []).length
    expect(moves).toBe(gated)
    expect(css).toContain(`@media (prefers-reduced-motion: reduce) { :where(${INTERACTIVE}) { transition-property: color, background-color, border-color, opacity, box-shadow, text-decoration-color; } }`)
  })

  test('the link shortcuts expand to unlayered utilities that fade the underline', async () => {
    expect(Object.keys(INTERACTION_SHORTCUTS).sort()).toEqual(['link-fade', 'link-quiet', 'link-underline'])
    const css = await generate('<a class="link-underline" href="#">a</a><a class="link-quiet" href="#">b</a><a class="link-fade" href="#">c</a>')
    expect(css).toContain('text-decoration-color: color-mix(in srgb,currentColor 40%,transparent)')
    expect(css).toMatch(/:hover[^{]*\{ ?text-decoration-color: currentColor/)
    expect(css).toMatch(/:hover[^{]*\{ ?opacity: 0\.85/)
    expect(css).not.toContain('@layer')
  })
})

describe('marketing buttons and links', () => {
  const css = () => marketing()

  test('buttons ease on the shared token, colour included', () => {
    const body = rule(css(), '.btn')
    for (const prop of ['color', 'background-color', 'border-color', 'box-shadow', 'translate', 'scale'])
      expect(body).toContain(`${prop} var(--t-interactive)`)
  })

  test('a ghost button fills, deepens and inks on hover instead of only swapping its border', () => {
    const body = rule(css(), '.btn.ghost:hover:not(:disabled, [aria-disabled="true"])')
    expect(body).toContain('background:')
    expect(body).toContain('box-shadow:')
    expect(body).toContain('color: var(--ink)')
  })

  test('buttons lift on hover and press on click, only when motion is welcome', () => {
    const motion = motionBlocks(css())
    expect(motion).toContain('.btn:hover:not(:disabled, [aria-disabled="true"]) { translate: 0 -1px; }')
    expect(motion).toContain('.btn:active:not(:disabled, [aria-disabled="true"]) { translate: 0 0; scale: 0.985; }')
  })

  test('the brand, nav, menu and footer links all ease', () => {
    const flatCss = flat(css())
    expect(flatCss).toContain('.brand:hover { opacity: 0.85; }')
    expect(flatCss).toContain('.nav-links a { transition: color var(--t-interactive); }')
    expect(flatCss).toContain('.nav-menu-panel a { transition: color var(--t-interactive), background-color var(--t-interactive); }')
    expect(rule(css(), '.footer-col a')).toContain('transition: color var(--t-interactive)')
  })
})

describe('the homepage controls', () => {
  const home = () => flat(HOME_CSS)

  test('the call-to-action pills ease colour, depth and motion together', () => {
    const body = rule(HOME_CSS, '.cta-pill')
    for (const prop of ['color', 'background-color', 'border-color', 'box-shadow', 'translate', 'scale'])
      expect(body).toContain(`${prop} var(--t-interactive, 150ms ease-in-out)`)
  })

  test('the ghost pill gains a rim and a shadow, not just a fill', () => {
    expect(home()).toContain('.cta-pill--ghost:hover { border-color: color-mix(in srgb, currentColor 30%, transparent); box-shadow:')
  })

  test('the primary pill lifts, its disc nudges, and a press settles it', () => {
    const motion = motionBlocks(HOME_CSS)
    expect(motion).toContain('.cta-pill:hover { translate: 0 -1px; }')
    expect(motion).toContain('.cta-pill:active { translate: 0 0; scale: 0.985; }')
    expect(motion).toContain('.cta-pill:hover .cta-pill-disc { translate: 2px 0; }')
    expect(rule(HOME_CSS, '.cta-pill-disc')).toContain('transition: translate var(--t-interactive, 150ms ease-in-out)')
  })

  test('the glass pause button, the tab pills and the text link all answer', () => {
    expect(home()).toContain('.hero-pause-btn:hover { border-color: rgba(255, 255, 255, 0.46); }')
    expect(home()).toContain('.tab-pill { transition: color var(--t-interactive, 150ms ease-in-out)')
    expect(home()).toContain('.text-link:hover { text-decoration-color: currentColor; }')
    expect(motionBlocks(HOME_CSS)).toContain('.hero-pause-btn:active, .tab-pill:active { translate: 0 0; scale: 0.97; }')
  })
})

describe('the sweep through buddy serve, signed in', () => {
  const sheet = flat(preflights().join('\n'))
  const view = (path: string) => readFileSync(new URL(`../../resources/${path}`, import.meta.url), 'utf8')

  test('use-case cards lift their border, surface and shadow on hover', () => {
    expect(sheet).toContain('.usecase:hover { border-color: var(--accent-line); background: var(--surface-2); box-shadow: 0 10px 28px -18px rgba(0, 0, 0, 0.5); }')
  })

  test('map pins ink their rim and the map controls ease on the token past the unlayered vendor sheet', () => {
    expect(sheet).toContain('.ahq-map-canvas .ahq-live-pin:hover i { border-color: var(--ink); }')
    expect(sheet).toContain('.tsmap-bar a, .tsmap-control-layers label { transition-duration: 150ms !important; transition-timing-function: ease-in-out !important; }')
  })

  test('the account trigger fills, the site option keeps a ring, and Site settings answers hover', () => {
    expect(sheet).toContain('.account-menu[open] > .account-trigger { border-color: var(--accent); background: color-mix(in srgb, var(--text) 6%, var(--panel)); }')
    expect(sheet).toContain('.proj-opt:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }')
    expect(sheet).toContain('.site-settings-shell > summary:hover { background: color-mix(in srgb, var(--text) 4%, transparent); }')
  })

  test('date presets name the chosen one, and the dashboard and account controls answer hover', () => {
    expect(view('components/DateRangePicker.stx').match(/:aria-current="pickIsActive\(/g)?.length).toBe(11)
    const dashboard = view('views/dashboard.stx')
    expect(dashboard.match(/hover:bg-\[color-mix\(in_srgb,var\(--text\)_6%,var\(--bg\)\)\]/g)?.length).toBe(2)
    expect(dashboard).toContain('bg-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_88%,#000)]')
    expect(view('views/account.stx')).toContain('<StxLink class="text-accent link-underline" to="/">Back to site</StxLink>')
  })

  test('the wordmarks and the DB-IP credit links answer hover', () => {
    expect(view('views/sites/new.stx')).toContain('class="text-2xl link-fade wordmark"')
    expect(view('views/visitor.stx')).toContain('class="text-xl link-fade wordmark"')
    expect(view('views/features/geography.stx').match(/class="link-underline" rel="noopener noreferrer"/g)?.length).toBe(2)
  })
})

/**
 * The Rex-style homepage: server-side highlighting, the scene's timing data,
 * and the CSS contract index.stx relies on.
 *
 * The homepage ships no script of its own. Tabs, the workflow accordion and
 * Play/Pause are radios and a checkbox that resources/data/home-css.ts drives
 * with `:checked` sibling selectors, so an id that drifts between the data,
 * the markup and the stylesheet breaks a control silently. These tests pin
 * that contract, the line budgets that keep the panes from clipping, the
 * copy the release gates look for, and the no-dash rule.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import theme from '../../config/css'
import { loadCssEngine } from '../../node_modules/@stacksjs/stx/dist/dev-server/ts-css.js'
import { mergeCssConfig } from '../../node_modules/@stacksjs/stx/dist/ts-css-config.js'
import { escapeHtml, highlightCli, highlightEvent, highlightHtml, highlightTs, visibleText } from '../../resources/data/highlight'
import {
  BEATS,
  faqs,
  heroEvents,
  heroSnippet,
  integrationTabs,
  LEFT_BUDGET,
  phoneDigest,
  pillars,
  RIGHT_BUDGET,
  timed,
  topSources,
  typingDuration,
  visitorsNow,
  workflowSteps,
} from '../../resources/data/home'
import { HOME_STEP_IDS, HOME_TAB_IDS } from '../../resources/data/home-css'

const ROOT = join(import.meta.dir, '../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const INDEX = read('resources/views/index.stx')
const PAGE = INDEX.slice(INDEX.indexOf('@section(\'content\')'), INDEX.indexOf('@endsection'))
const CSS = ((theme as { preflights?: { getCSS: () => string }[] }).preflights ?? []).map(p => p.getCSS()).join('\n')
const HOME_START = CSS.indexOf('.home-bento {')
const DASHES = /[\u2013\u2014]/

async function generate(markup: string): Promise<string> {
  const engine = await loadCssEngine()
  if (!engine?.extractClasses)
    throw new Error('The installed STX CSS engine is required')
  const merged = mergeCssConfig(engine.defaultConfig || engine.config, theme)
  const generator = new engine.CSSGenerator(merged.config)
  for (const name of [...engine.extractClasses(markup)])
    generator.generate(name)
  return generator.toCSS(false, false)
}

describe('server-side highlighting', () => {
  test('escapes markup before it is wrapped', () => {
    // Quotes stay literal on purpose: the output only ever lands in element
    // content, and the string tokenizers match on the quote characters.
    expect(escapeHtml('<a href="x">&</a>')).toBe('&lt;a href="x"&gt;&amp;&lt;/a&gt;')
    expect(highlightCli('echo "<script>"')).not.toContain('<script>')
    expect(highlightTs('const a = "<b>"')).not.toContain('<b>')
    expect(highlightHtml('<script src="x"></script>')).not.toContain('<script')
  })

  test('the visible text survives highlighting unchanged', () => {
    for (const line of [heroSnippet, '<!-- in your <head> -->', '  data-site="YOUR_SITE_ID"></script>'])
      expect(visibleText(highlightHtml(line))).toBe(line)
    for (const line of ['window.analyticshq?.(\'Signup completed\', {', 'import { tsAnalyticsStxConfig } from \'@ts-analytics/tracking/stx\''])
      expect(visibleText(highlightTs(line))).toBe(line)
    const cli = 'curl https://analyticshq.org/collect -H "Authorization: Bearer $ANALYTICSHQ_READ_KEY" # server event'
    expect(visibleText(highlightCli(cli))).toBe(cli)
  })

  test('tokens get their classes', () => {
    const html = highlightHtml('<script defer src="https://analyticshq.org/script.js">')
    expect(html).toContain('<span class="tok-tag">script</span>')
    expect(html).toContain('<span class="tok-prop">src</span>')
    expect(html).toContain('<span class="tok-str">"https://analyticshq.org/script.js"</span>')
    expect(highlightTs('import { a } from \'b\'')).toContain('<span class="tok-cmd">import</span>')
    expect(highlightTs('// note')).toContain('tok-com')
    const cli = highlightCli('buddy hq:connect analyticshq --dry-run')
    expect(cli).toContain('<span class="tok-cmd">buddy</span>')
    expect(cli).toContain('<span class="tok-fn">hq:connect</span>')
    expect(cli).toContain('<span class="tok-flag">--dry-run</span>')
  })

  test('an event row carries its tone on the badge', () => {
    const html = highlightEvent({ verb: 'VIEW', target: '/pricing', result: 'google', time: 'DE', tone: 'info' })
    expect(html).toContain('evt-badge--info')
    expect(visibleText(html)).toBe('VIEW/pricinggoogleDE')
  })
})

describe('scene timing', () => {
  test('typing time scales with length and stays within bounds', () => {
    expect(typingDuration(1)).toBe(260)
    expect(typingDuration(200)).toBe(900)
    const line = timed('hello', 120)
    expect(line.chars).toBe(5)
    expect(line.style).toBe(`--delay:120ms;--chars:5;--dur:${typingDuration(5)}ms`)
  })

  test('the story runs in order: script, views, signup, goal, funnel, digest', () => {
    const order = [BEATS.script, BEATS.views, BEATS.signup, BEATS.goal, BEATS.funnel, BEATS.digest]
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    const delays = heroEvents.map(line => line.delayMs)
    expect([...delays].sort((a, b) => a - b)).toEqual(delays)
  })

  test('the phone and the desktop end on the same beat', () => {
    expect(phoneDigest[0].delayMs).toBe(BEATS.digest)
    expect(heroEvents.at(-1)?.delayMs).toBe(BEATS.digest)
    expect(visitorsNow.filter(state => state.final)).toHaveLength(1)
  })

  test('left-pane lines fit 44 characters and right-pane lines fit 28', () => {
    const left = [...heroEvents, ...workflowSteps.flatMap(step => step.output)]
    const right = [...topSources, ...phoneDigest]
    for (const line of left) expect({ line: line.text, over: line.text.length > LEFT_BUDGET }).toEqual({ line: line.text, over: false })
    for (const line of right) expect({ line: line.text, over: line.text.length > RIGHT_BUDGET }).toEqual({ line: line.text, over: false })
  })
})

describe('the CSS-only controls', () => {
  test('integration tabs match the ids the stylesheet styles', () => {
    expect(integrationTabs.map(tab => tab.id)).toEqual([...HOME_TAB_IDS])
    for (const id of HOME_TAB_IDS)
      expect(CSS).toContain(`#it-${id}:checked ~ .tabs-ui .tab-panel[data-tab="${id}"]`)
  })

  test('workflow steps match the ids the stylesheet styles', () => {
    expect(workflowSteps.map(step => step.id)).toEqual([...HOME_STEP_IDS])
    expect(workflowSteps.map(step => step.num)).toEqual(['01', '02', '03', '04', '05', '06'])
    for (const id of HOME_STEP_IDS)
      expect(CSS).toContain(`#wf-${id}:checked ~ .wf-grid .wf-out[data-step="${id}"]`)
  })

  test('the markup renders the radios before the UI they drive', () => {
    expect(PAGE.indexOf('id="it-{{ tab.id }}"')).toBeLessThan(PAGE.indexOf('<div class="tabs-ui">'))
    expect(PAGE.indexOf('id="wf-{{ step.id }}"')).toBeLessThan(PAGE.indexOf('<div class="wf-grid">'))
    expect(PAGE.indexOf('id="hero-pause"')).toBeLessThan(PAGE.indexOf('hero-desktop-card'))
  })

  test('Play/Pause pauses both the desktop and the phone pane', () => {
    expect(CSS).toMatch(/\.hero-pause-input:checked ~ \.hero-backdrop \*[^{]*\{[^}]*animation-play-state:\s*paused/)
    expect(PAGE).toContain('class="bento-pane hero-backdrop hero-desktop-card"')
    expect(PAGE).toContain('class="bento-pane hero-backdrop hero-phone-card"')
  })

  test('reduced motion shows every line finished and hides the pause control', () => {
    const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)', HOME_START))
    expect(block).toMatch(/\.typed \{\s*animation: none;/)
    expect(block).toContain('.hero-pause-btn { display: none; }')
    expect(block).toContain('.phone-mail { animation: none; }')
  })

  test('a typed line rests on its finished state, not on the animation fill', () => {
    const start = CSS.indexOf('  .typed {', HOME_START)
    const rule = CSS.slice(start, CSS.indexOf('}', start))
    expect(rule).not.toContain('clip-path: inset(0 100%')
    expect(rule).toContain('backwards')
    expect(rule).not.toMatch(/\bboth\b|\bforwards\b/)
  })

  test('every rule is scoped to the page that renders the bento', () => {
    // A stray unscoped .tab-pill or .tier would reach the other twenty
    // marketing pages, which share the layout group.
    const home = read('resources/data/home-css.ts')
    expect(home).toContain('export const HOME = \'html:has(meta[name="stx-layout-group"][content="marketing"]):has(.home-bento)\'')
    expect(PAGE).toContain('<div class="home-bento">')
  })
})

describe('first paint stays cheap and readable', () => {
  // statushq's port scored 90 on Lighthouse mobile with every band animating
  // offscreen, and failed visual:validate on text measured against the wrong
  // background. Both fixes are pinned here.
  test('offscreen bands and the stacked hero panes skip rendering', () => {
    expect(CSS).toMatch(/#features, #how \{\s*content-visibility: auto;\s*contain-intrinsic-size: auto \d+px;/)
    expect(CSS).toMatch(/\.hero-desktop-card, \.hero-phone-card \{\s*content-visibility: auto;/)
  })

  test('no text animation fades, so a mid-animation contrast sample still passes', () => {
    // Lighthouse caught a typed line at 3.58:1 and a counter at 1.79:1 while
    // they faded in. Lines, values and the mail card now move without opacity.
    for (const name of ['home-term-line', 'home-state-in', 'home-state-out', 'home-card-in']) {
      const start = CSS.indexOf(`@keyframes ${name} {`)
      expect(start).toBeGreaterThan(-1)
      const block = CSS.slice(start, CSS.indexOf('\n}', start))
      expect({ name, fades: block.includes('opacity') }).toEqual({ name, fades: false })
    }
  })

  test('the shared footer keeps AA contrast on the greyer light canvas', () => {
    // The layout's --faint (#5e6d6b) is 4.41:1 on #e3e9e7; this is 5.05:1.
    expect(read('resources/data/home-css.ts')).toMatch(/const LIGHT_TOKENS = `--bento-canvas: #e3e9e7;[^`]*--faint: #56645f;/)
  })

  test('the wallpaper has a solid base color for contrast checks', () => {
    expect(CSS).toMatch(/\.hero-backdrop \{[^}]*linear-gradient[^}]*background-color: #0b5f58;/)
  })
})

describe('the page contract', () => {
  test('no client script of its own', () => {
    expect(PAGE).not.toContain('<script')
    expect(INDEX).not.toContain('<script client>')
  })

  test('keeps the exact hero sentence the Lighthouse script and smoke check look for', () => {
    expect(read('scripts/audit-lighthouse.ts')).toContain('Web analytics that leaves no trace.')
    expect(PAGE).toContain('<h1 id="hero-heading" class="home-title">Web analytics that leaves no trace.</h1>')
  })

  test('the FAQ is also structured data, from the same list', () => {
    expect(PAGE).toContain('\'@type\': \'FAQPage\'')
    expect(PAGE).toContain('@foreach (faqs as item)')
    expect(faqs.length).toBeGreaterThan(3)
  })

  test('pillars are internal feature pages, linked through StxLink', () => {
    expect(pillars.every(p => p.href.startsWith('/features/'))).toBe(true)
    expect(PAGE).toContain('<StxLink class="pillar" to="{{ pillar.href }}">')
  })

  test('the script size claim matches the tracker the site serves', () => {
    // The old homepage claimed less than half the real size; it is about 5 KB gzipped.
    const source = PAGE + read('resources/data/home.ts')
    expect(source).not.toMatch(/under 2 ?KB/i)
    const gzipped = Bun.gzipSync(new Uint8Array(readFileSync(join(ROOT, 'public/script.js')))).length
    expect(gzipped).toBeLessThan(6 * 1024)
  })

  test('no em or en dashes in the homepage, its data, its stylesheet or this file', () => {
    for (const path of ['resources/views/index.stx', 'resources/data/home.ts', 'resources/data/highlight.ts', 'resources/data/home-css.ts', 'tests/unit/marketing-rex-layout.test.ts'])
      expect({ path, dash: DASHES.test(read(path)) }).toEqual({ path, dash: false })
  })
})

describe('icon CSS', () => {
  test('the hugeicons the page and its scene data use generate', async () => {
    const source = INDEX + read('resources/data/home.ts')
    const icons = [...new Set([...source.matchAll(/i-hugeicons-[a-z0-9-]+/g)].map(m => m[0]))]
    expect(icons.length).toBeGreaterThan(5)
    const css = await generate(`<i class="${icons.join(' ')}"></i>`)
    expect(icons.filter(icon => !css.includes(icon))).toEqual([])
  })
})

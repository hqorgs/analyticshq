/**
 * Scene data for the homepage's cinema-bento layout.
 *
 * The view stays a template: every animated line, tab, step and pillar is
 * declared here as plain data, highlighted on the server, and timed on one
 * millisecond clock so the desktop window and the phone tell one story in
 * lockstep. The CSS reads three custom properties per line (`--delay`,
 * `--chars`, `--dur`) and does the rest; nothing here runs in the browser.
 *
 * Honesty notes, because this is marketing copy:
 * - The tracker is about 5 KB gzipped (11.9 KB raw), measured from
 *   https://analyticshq.org/script.js. The old homepage claimed less than half that.
 * - Digests are weekly or monthly (app/Jobs/SendAnalyticsDigest.ts) and
 *   alerts are hourly (app/Jobs/RunAnalyticsAlerts.ts). Nothing says daily.
 * - The visitor id is `sha256(ip | ua | siteId | salt)` with a salt that
 *   rotates every UTC day by default (PRIVACY.md).
 * - Server events, funnels, `buddy hq:connect` and the importers are the
 *   real routes and scripts in routes/, docs/reference/ and package.json.
 * - The phone shows the dashboard in a mobile browser and a mail
 *   notification, not a native app.
 */
import type { EventLine } from './highlight'
import { highlightCli, highlightEvent, highlightHtml, highlightTs, visibleText } from './highlight'

/** Left-pane and right-pane character budgets, so nothing clips at 1440px or 390px. */
export const LEFT_BUDGET = 44
export const RIGHT_BUDGET = 28

/** One line of a panel, already highlighted, with its place on the clock. */
export interface TimedLine {
  html: string
  text: string
  kind: string
  delayMs: number
  chars: number
  durMs: number
  /** The three custom properties the CSS animates from, as an inline style value. */
  style: string
}

/** Typing speed: about 18ms a character, never faster than 260ms or slower than 900ms. */
export function typingDuration(chars: number): number {
  return Math.min(900, Math.max(260, chars * 18))
}

export function timed(html: string, delayMs: number, kind = 'line'): TimedLine {
  const text = visibleText(html)
  const chars = Math.max(1, text.length)
  const durMs = typingDuration(chars)
  return { html, text, kind, delayMs, chars, durMs, style: `--delay:${delayMs}ms;--chars:${chars};--dur:${durMs}ms` }
}

/** A value that appears at `inMs` and, unless it is the last one, leaves at `outMs`. */
export interface TimedState {
  label: string
  inMs: number
  outMs: number | null
  final: boolean
  style: string
}

function states(list: Array<[string, number]>): TimedState[] {
  return list.map(([label, inMs], index) => {
    const next = list[index + 1]
    const outMs = next ? next[1] : null
    return { label, inMs, outMs, final: !next, style: `--in:${inMs}ms;--out:${outMs ?? 0}ms` }
  })
}

// ── Hero: one morning of traffic, start to finish ───────────────────────

/** The beats of the story, on one clock. */
export const BEATS = {
  script: 0,
  views: 450,
  signup: 2300,
  goal: 2900,
  funnel: 3700,
  digest: 4900,
} as const

const evt = (verb: string, target: string, result: string, time: string, tone: EventLine['tone']): EventLine => ({ verb, target, result, time, tone })

/** Desktop left pane: the event stream. */
const EVENTS: Array<[EventLine, number]> = [
  [evt('SCRIPT', '/script.js', '0 cookies', '', 'ok'), BEATS.script],
  [evt('VIEW', '/', 'direct', 'US', 'info'), BEATS.views],
  [evt('VIEW', '/pricing', 'google', 'DE', 'info'), 800],
  [evt('VIEW', '/blog/cookieless', 'hn', 'GB', 'info'), 1150],
  [evt('VIEW', '/docs/install', 'github', 'JP', 'info'), 1500],
  [evt('EVENT', 'Signup completed', 'pro', '', 'goal'), BEATS.signup],
  [evt('GOAL', 'Signup completed', '+1', '42', 'ok'), BEATS.goal],
  [evt('VIEW', '/pricing', 'x.com', 'CA', 'info'), 3300],
  [evt('FUNNEL', 'pricing to signup', '13.2%', '', 'goal'), BEATS.funnel],
  [evt('MAIL', 'weekly digest, 3 people', 'sent', '', 'ok'), BEATS.digest],
]

export const heroEvents: TimedLine[] = EVENTS.map(([line, delay]) => {
  const row = timed(highlightEvent(line), delay, `evt evt--${line.tone}`)
  // The row is a grid, so its visible width is the parts plus one gap each.
  return { ...row, text: [line.verb, line.target, line.result, line.time].filter(Boolean).join(' ') }
})

/** Desktop right pane: how many people are on the site right now. */
export const visitorsNow = states([
  ['3', BEATS.script],
  ['12', 800],
  ['19', 1500],
  ['24', 3300],
])

/** Desktop right pane: top sources, filling in as the views arrive. */
export const topSources: TimedLine[] = [
  ['google', '38%', 1000],
  ['direct', '24%', 1300],
  ['hn', '17%', 1700],
  ['github', '11%', 2100],
].map(([name, share, delay]) => {
  const line = timed(`<span class="src-name">${name}</span><span class="src-share">${share}</span>`, Number(delay), 'src')
  return { ...line, text: `${name} ${share}` }
})

/** Today's traffic, one bar per hour, as a share of the busiest hour. */
export const hourBars: number[] = [18, 12, 9, 7, 6, 8, 14, 26, 41, 55, 63, 71, 68, 74, 80, 77, 72, 84, 90, 86, 70, 58, 44]

/** The current hour grows as the story plays. */
export const currentHour = states([
  ['36', 0],
  ['58', 1500],
  ['79', BEATS.funnel],
])

export const consentFigure = timed('Consent prompts shown: 0', BEATS.digest + 300, 'consent-figure')

/** Phone: the dashboard in a mobile browser, on the same clock. */
export const phoneVisitors = states([
  ['1,204', 0],
  ['1,231', 1500],
  ['1,258', 3300],
])

export const phoneSignups = states([
  ['41', 0],
  ['42', BEATS.goal],
])

export const phonePages = [
  { path: '/pricing', share: 100 },
  { path: '/', share: 72 },
  { path: '/blog/cookieless', share: 48 },
  { path: '/docs/install', share: 31 },
]

export const phoneDigest: TimedLine[] = [
  timed('Weekly digest, yourapp.com', BEATS.digest, 'phone-mail-title'),
  timed('8,412 visitors, up 18%', BEATS.digest + 250, 'phone-mail-body'),
]

/** The install line under the hero CTAs: the real tracker tag. */
export const heroSnippet = '<script defer src="https://analyticshq.org/script.js" data-site="ID"></script>'
export const heroSnippetHtml = highlightHtml(heroSnippet)

/** Where the tracker and the dashboard already run. */
export const platforms = [
  { icon: 'i-hugeicons-html-5', label: 'Any HTML site' },
  { icon: 'i-hugeicons-react', label: 'React and Next.js' },
  { icon: 'i-hugeicons-typescript-01', label: 'TypeScript SDK' },
  { icon: 'i-hugeicons-apple', label: 'macOS menu bar app' },
  { icon: 'i-hugeicons-smart-phone-01', label: 'Mobile and desktop apps' },
]

// ── Band: integration tabs ──────────────────────────────────────────────

type Lang = 'html' | 'ts' | 'cli' | 'plain'

function render(lang: Lang, line: string): string {
  if (lang === 'html')
    return highlightHtml(line)
  if (lang === 'ts')
    return highlightTs(line)
  if (lang === 'cli')
    return highlightCli(line)
  return line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export interface IntegrationTab {
  id: string
  label: string
  icon: string
  title: string
  lead: string
  points: string[]
  panelTitle: string
  lines: TimedLine[]
  href: string
}

function lines(list: Array<[Lang, string]>): TimedLine[] {
  return list.map(([lang, line], index) => timed(render(lang, line), 120 + index * 140, lang))
}

export const integrationTabs: IntegrationTab[] = [
  {
    id: 'script',
    label: 'Script Tag',
    icon: 'i-hugeicons-html-5',
    title: 'One tag, and the numbers start.',
    lead: 'Paste it into your head. Page views flow at once, single-page apps included, through the History API.',
    points: ['One deferred script, about 5 KB gzipped', 'No cookies, no storage, no consent prompt', 'Serve it from your own domain if you like'],
    panelTitle: 'index.html',
    lines: lines([
      ['html', '<!-- in your <head> -->'],
      ['html', '<script defer'],
      ['html', '  src="https://analyticshq.org/script.js"'],
      ['html', '  data-site="YOUR_SITE_ID"></script>'],
    ]),
    href: '/docs',
  },
  {
    id: 'stacks',
    label: 'Stacks / STX',
    icon: 'i-hugeicons-source-code',
    title: 'Built for the stack you already run.',
    lead: 'Stacks apps add one line of config. Vue and Nuxt get an official plugin and module from the same package.',
    points: ['Typed config for Stacks and stx', 'Vue plugin and Nuxt module', 'A typed track() for custom events'],
    panelTitle: 'config/ui.ts',
    lines: lines([
      ['ts', '// bun add @ts-analytics/tracking'],
      ['ts', 'import { tsAnalyticsStxConfig } from \'@ts-analytics/tracking/stx\''],
      ['ts', ''],
      ['ts', 'export default {'],
      ['ts', '  analytics: tsAnalyticsStxConfig({ appId: \'YOUR_SITE_ID\' }),'],
      ['ts', '}'],
      ['ts', '// Vue: \'@ts-analytics/tracking/vue\''],
    ]),
    href: '/docs',
  },
  {
    id: 'events',
    label: 'Custom Events',
    icon: 'i-hugeicons-mouse-left-click-01',
    title: 'Count the moments that matter.',
    lead: 'Name an event in the browser, tag a button with no script at all, or post one from your server with a read key.',
    points: ['One call, any properties', 'data-analyticshq-event on plain markup', 'Server events for payments and jobs'],
    panelTitle: 'Anywhere in your app',
    lines: lines([
      ['ts', 'window.analyticshq?.(\'Signup completed\', {'],
      ['ts', '  plan: \'pro\','],
      ['ts', '})'],
      ['html', '<!-- or with no script at all -->'],
      ['html', '<button data-analyticshq-event="Signup completed">'],
    ]),
    href: '/features/goals',
  },
  {
    id: 'funnels',
    label: 'Funnels',
    icon: 'i-hugeicons-funnel',
    title: 'See exactly where people drop off.',
    lead: 'Line up page and event steps in order. Each step shows how many visitors reached it and where the rest left.',
    points: ['Page and event steps, in order', 'The same filters and segments as every report', 'Goals count conversions in any date range'],
    panelTitle: 'Funnel: pricing to signup',
    lines: lines([
      ['plain', '1  Viewed /pricing        2,410  100%'],
      ['plain', '2  Started signup           612   25.4%'],
      ['plain', '3  Signup completed         318   13.2%'],
      ['plain', '   Left after step 1      1,798'],
    ]),
    href: '/features/goals',
  },
  {
    id: 'api',
    label: 'API / CLI',
    icon: 'i-hugeicons-command-line',
    title: 'Your data, from the terminal.',
    lead: 'Connect a Stacks app in one command, read a summary with a read key, and bring your history with you.',
    points: ['buddy hq:connect hands an app its site and key', 'Read keys for summaries and server events', 'Import from Google Analytics and Fathom'],
    panelTitle: 'Terminal',
    lines: lines([
      ['cli', '# link a Stacks app to its site'],
      ['cli', 'buddy hq:connect analyticshq'],
      ['cli', '# backfill your history, dry run first'],
      ['cli', 'bun run import:fathom -- --dry-run'],
      ['cli', 'curl https://analyticshq.org/collect \\'],
      ['cli', '  -H "Authorization: Bearer $ANALYTICSHQ_READ_KEY"'],
    ]),
    href: '/features/import',
  },
]

// ── Band: the six-step workflow ─────────────────────────────────────────

export interface WorkflowStep {
  id: string
  /** Two-digit position, shown beside the title. */
  num: string
  title: string
  text: string
  command: string
  paneTitle: string
  output: TimedLine[]
}

function out(list: Array<[EventLine, number]>): TimedLine[] {
  return list.map(([line, delay]) => timed(highlightEvent(line), delay, `evt evt--${line.tone}`))
}

const WORKFLOW: Array<Omit<WorkflowStep, 'num'>> = [
  {
    id: 'install',
    title: 'Add the script',
    text: 'One tag in your head, or one line of config in a Stacks app.',
    command: highlightHtml('<script defer src="https://analyticshq.org/script.js">'),
    paneTitle: 'First minute',
    output: out([
      [evt('GET', '/script.js', '200', '5 KB', 'ok'), 120],
      [evt('VIEW', '/', 'direct', 'US', 'info'), 420],
      [evt('VIEW', '/pricing', 'google', 'DE', 'info'), 720],
    ]),
  },
  {
    id: 'privacy',
    title: 'Count visitors, not people',
    text: 'A one-way hash with a salt that rotates every day. No cookie, and no IP address is ever stored.',
    command: highlightTs('id = sha256(ip | ua | siteId | dailySalt)'),
    paneTitle: 'What is kept',
    output: out([
      [evt('COOKIE', 'none written', '0', '', 'ok'), 120],
      [evt('IP', 'hashed, then dropped', 'gone', '', 'ok'), 420],
      [evt('SALT', 'rotates at UTC midnight', 'daily', '', 'info'), 720],
    ]),
  },
  {
    id: 'live',
    title: 'Watch it live',
    text: 'Who is on the site now, what they are reading, and where they came from.',
    command: highlightCli('GET /api/sites/{siteId}/realtime'),
    paneTitle: 'Right now',
    output: out([
      [evt('LIVE', 'visitors on the site', '24', '', 'info'), 120],
      [evt('TOP', '/pricing', '9', '', 'info'), 420],
      [evt('SOURCE', 'google', '38%', '', 'info'), 720],
    ]),
  },
  {
    id: 'goals',
    title: 'Mark what counts',
    text: 'Turn a page or an event into a goal, then line goals up into a funnel.',
    command: highlightTs('analyticshq(\'Signup completed\', { plan: \'pro\' })'),
    paneTitle: 'Goals and funnels',
    output: out([
      [evt('GOAL', 'Signup completed', '318', '', 'ok'), 120],
      [evt('FUNNEL', 'pricing to signup', '13.2%', '', 'goal'), 420],
      [evt('DROP', 'after /pricing', '1,798', '', 'warn'), 720],
    ]),
  },
  {
    id: 'segments',
    title: 'Slice it, never sampled',
    text: 'Filter by page, source, country or device and save the view as a segment. Every count is exact.',
    command: highlightCli('country:DE  source:google  device:mobile'),
    paneTitle: 'Segment',
    output: out([
      [evt('FILTER', 'country is Germany', '1,102', '', 'info'), 120],
      [evt('FILTER', 'source is google', '418', '', 'info'), 420],
      [evt('SAVE', 'segment: DE search', 'saved', '', 'ok'), 720],
    ]),
  },
  {
    id: 'digest',
    title: 'Hear about it',
    text: 'A weekly or monthly digest for the whole team, and hourly alerts when traffic moves.',
    command: highlightCli('digest: weekly  alerts: hourly'),
    paneTitle: 'Notifications',
    output: out([
      [evt('MAIL', 'weekly digest, 3 people', 'sent', '', 'ok'), 120],
      [evt('ALERT', 'visitors down 40% in 1h', 'sent', '', 'warn'), 420],
      [evt('MAIL', 'monthly digest on the 1st', 'next', '', 'info'), 720],
    ]),
  },
]

export const workflowSteps: WorkflowStep[] = WORKFLOW.map((step, index) => ({ ...step, num: String(index + 1).padStart(2, '0') }))

// ── Band: pillars ───────────────────────────────────────────────────────

export const pillars = [
  { icon: 'i-hugeicons-activity-01', title: 'Real-time', text: 'Who is here now, and what they are reading.', href: '/features/real-time' },
  { icon: 'i-hugeicons-analytics-01', title: 'Exact metrics', text: 'Views, sessions and bounce, never sampled.', href: '/features/metrics' },
  { icon: 'i-hugeicons-route-01', title: 'Sources', text: 'Search, social and referrers, classified for you.', href: '/features/sources' },
  { icon: 'i-hugeicons-target-02', title: 'Goals and funnels', text: 'Events, conversions and campaigns.', href: '/features/goals' },
  { icon: 'i-hugeicons-earth', title: 'Geography', text: 'Countries and cities on first-party maps.', href: '/features/geography' },
  { icon: 'i-hugeicons-dashboard-speed-01', title: 'Web Vitals', text: 'Real-user LCP, INP and CLS beside traffic.', href: '/features/web-vitals' },
  { icon: 'i-hugeicons-user-shield-01', title: 'Privacy', text: 'No cookies, no banner, no personal data.', href: '/features/privacy' },
  { icon: 'i-hugeicons-database-import', title: 'Imports', text: 'Bring your Google Analytics and Fathom history.', href: '/features/import' },
]

// ── Band: FAQ (also the FAQPage structured data) ────────────────────────

export const faqs = [
  { q: 'Do I need a cookie banner?', a: 'AnalyticsHQ writes nothing to a visitor\'s device and stores no personal data, so there is no cookie for a banner to ask about.' },
  { q: 'How are unique visitors counted without cookies?', a: 'Each visitor is a one-way hash of the IP address, user agent, site and a salt that rotates every UTC day. The IP itself is never stored.' },
  { q: 'Will the script slow my site down?', a: 'It is one deferred, first-party script of about 5 KB gzipped, so it never blocks rendering.' },
  { q: 'Can I bring my Google Analytics history?', a: 'Yes. Import a Google Analytics export or backfill from the Fathom API, and every trend carries on.' },
  { q: 'Can I host it myself?', a: 'Yes. AnalyticsHQ is MIT licensed and runs on your own server with PostgreSQL, with no limits.' },
]

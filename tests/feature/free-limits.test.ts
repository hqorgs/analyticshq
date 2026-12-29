/**
 * The Free plan's limits (hqorgs/analyticshq#50), through the router and
 * against a real database: one site, 30 days of history, and 10,000 events a
 * month that are counted but never refused.
 *
 * tests/unit/free-limits.test.ts covers the arithmetic and checks the source.
 * This one creates real accounts, sites and rows and asks the app, so it fails
 * if a handler stops calling the plan-aware code, or the prune job starts
 * deleting what it should only count.
 *
 * Billing is switched on with a placeholder Stripe key: plans only exist where
 * billing does (`billingEnabled()` in config/plans.ts). Nothing here reaches
 * Stripe. Needs PostgreSQL and a checkout with no `.env` (see
 * tests/feature/support/app.ts), which CI has. Locally, from a clean clone:
 *
 *   STACKS_TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres \
 *     bun test ./tests/feature/free-limits.test.ts
 */
import type { RunningApp } from './support/app'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { pruneOlderThan } from '../../app/Analytics/prune'
import { freeSiteIdsSql, retentionFloor } from '../../app/Analytics/retention'
import { monthStart } from '../../app/Analytics/usage'
import { DEFAULT_PLAN, PLAN_LIMITS } from '../../config/plans'
import { canStart, startApp } from './support/app'

const DAY = 864e5
const PASSWORD = `pw-${randomBytes(9).toString('hex')}`
const RUN = randomBytes(3).toString('hex')
const FREE = PLAN_LIMITS[DEFAULT_PLAN]!
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()

interface Account { cookie: string, id: number, site: string }

let app: RunningApp
const accounts: Record<'free' | 'pro' | 'admin', Account> = {
  free: { cookie: '', id: 0, site: '' },
  pro: { cookie: '', id: 0, site: '' },
  admin: { cookie: '', id: 0, site: '' },
}

async function register(name: string): Promise<{ cookie: string, id: number }> {
  const email = `${name.toLowerCase()}-${RUN}@example.test`
  const answer = await app.ask('POST', '/register', { json: { name, email, password: PASSWORD, _hp: '', _renderedMs: 6000 } })
  expect(answer.status, answer.text.slice(0, 300)).toBeLessThan(300)
  const rows = await app.sql.unsafe('SELECT id FROM users WHERE email = $1', [email]) as { id: number }[]
  return { cookie: answer.cookie, id: Number(rows[0]?.id) }
}

async function addSite(cookie: string, name: string): Promise<{ status: number, body: Record<string, unknown> }> {
  const answer = await app.ask('POST', '/api/sites', { cookie, json: { name, domain: `${name.toLowerCase()}-${RUN}.example.test` } })
  return { status: answer.status, body: answer.body }
}

/**
 * `count` page views on a site at `at`, each in its own session that started
 * then, the way the tracker writes them.
 */
async function seedVisits(site: string, tag: string, count: number, at: string): Promise<void> {
  await app.sql.unsafe(
    `INSERT INTO sessions (id, site_id, visitor_id, entry_path, started_at)
     SELECT 's-' || $2 || '-' || g, $1, 'v-' || $2 || '-' || g, '/', $3
     FROM generate_series(1, $4::int) g`,
    [site, tag, at, count],
  )
  await app.sql.unsafe(
    `INSERT INTO page_views (id, site_id, session_id, visitor_id, path, timestamp)
     SELECT 'p-' || $2 || '-' || g, $1, 's-' || $2 || '-' || g, 'v-' || $2 || '-' || g, '/', $3
     FROM generate_series(1, $4::int) g`,
    [site, tag, at, count],
  )
}

/** Page views this month across the account's sites: what the allowance counts. */
async function eventsThisMonth(ownerId: number): Promise<number> {
  const rows = await app.sql.unsafe(
    `SELECT (SELECT COUNT(*) FROM page_views WHERE site_id IN (SELECT id FROM sites WHERE owner_id = $1) AND timestamp >= $2)
          + (SELECT COUNT(*) FROM custom_events WHERE site_id IN (SELECT id FROM sites WHERE owner_id = $1) AND timestamp >= $2) AS n`,
    [ownerId, monthStart()],
  ) as { n: string | number }[]
  return Number(rows[0]?.n ?? 0)
}

/** Top an account up to `target` events this month with bare page views. */
async function fillMonthTo(account: Account, target: number): Promise<void> {
  const missing = target - await eventsThisMonth(account.id)
  if (missing <= 0)
    return
  await app.sql.unsafe(
    `INSERT INTO page_views (id, site_id, visitor_id, path, timestamp)
     SELECT 'm-' || $2 || '-' || g, $1, 'mv-' || g, '/', $3
     FROM generate_series(1, $4::int) g`,
    [account.site, `${account.id}-${target}`, new Date(Date.now() - 60_000).toISOString(), missing],
  )
}

async function dashboard(account: Account): Promise<string> {
  const answer = await app.ask('GET', `/dashboard?site=${encodeURIComponent(account.site)}`, { cookie: account.cookie })
  expect(answer.status, answer.text.slice(0, 300)).toBe(200)
  return answer.text
}

const NEARING = 'events Free includes this month. Upgrade to Pro'
const OVER = `past the ${FREE.monthlyEvents.toLocaleString('en-US')} events Free includes this month. Every event is still recorded.`

async function pageViews(site: string, olderThan?: string): Promise<number> {
  const rows = await app.sql.unsafe(
    `SELECT COUNT(*)::int AS n FROM page_views WHERE site_id = $1${olderThan ? ' AND timestamp < $2' : ''}`,
    olderThan ? [site, olderThan] : [site],
  ) as { n: number }[]
  return rows[0]?.n ?? 0
}

describe.skipIf(!canStart)('the Free limits, through the router (#50)', () => {
  beforeAll(async () => {
    app = await startApp('analyticshq_free_limits', { STRIPE_SECRET_KEY: 'sk_test_placeholder_free_limits' })

    for (const [key, name] of [['free', 'Freya'], ['pro', 'Priya'], ['admin', 'Adele']] as const)
      Object.assign(accounts[key], await register(name))

    // Pro is an active default subscription; a platform admin is the flag on
    // the user row. Both set before any site exists, so no plan is cached.
    await app.sql.unsafe(`INSERT INTO subscriptions (type, plan, provider_status, user_id) VALUES ('default', 'pro', 'active', $1)`, [accounts.pro.id])
    await app.sql.unsafe('UPDATE users SET is_platform_admin = true WHERE id = $1', [accounts.admin.id])

    for (const key of ['free', 'pro', 'admin'] as const) {
      const created = await addSite(accounts[key].cookie, `${key}one`)
      expect(created.status, JSON.stringify(created.body)).toBeLessThan(300)
      const rows = await app.sql.unsafe('SELECT id FROM sites WHERE owner_id = $1 ORDER BY created_at LIMIT 1', [accounts[key].id]) as { id: string }[]
      accounts[key].site = String(rows[0]?.id)
    }

    // Five visits two days ago and three from sixty days ago on every site:
    // inside and outside Free's 30-day window.
    for (const key of ['free', 'pro', 'admin'] as const) {
      await seedVisits(accounts[key].site, `${key}-new`, 5, ago(2))
      await seedVisits(accounts[key].site, `${key}-old`, 3, ago(60))
    }
  }, 180_000)

  afterAll(async () => {
    await app?.close()
  }, 30_000)

  describe('one site', () => {
    test('a Free account is refused a second site, with the way to upgrade', async () => {
      const second = await addSite(accounts.free.cookie, 'freetwo')
      expect(second.status).toBe(402)
      expect(second.body.upgradeUrl).toBe('/pricing')
      expect(String(second.body.error)).toContain('site')
      expect(await app.sql.unsafe('SELECT id FROM sites WHERE owner_id = $1', [accounts.free.id])).toHaveLength(1)
    })

    test('Pro and platform admin accounts add a second site', async () => {
      expect((await addSite(accounts.pro.cookie, 'protwo')).status).toBeLessThan(300)
      expect((await addSite(accounts.admin.cookie, 'admintwo')).status).toBeLessThan(300)
    })
  })

  describe('30 days of history', () => {
    const stats = async (account: Account) => {
      const from = ago(90)
      const answer = await app.ask('GET', `/api/sites/${encodeURIComponent(account.site)}/stats?from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date().toISOString())}`, { cookie: account.cookie })
      expect(answer.status, answer.text.slice(0, 300)).toBe(200)
      return { asked: from, views: Number(answer.body.views), range: answer.body.range as { from: string, to: string } }
    }

    test('a Free site asked for 90 days gets the last 30, and the range says so', async () => {
      const { views, range } = await stats(accounts.free)
      expect(views).toBe(5)
      expect(range.from).toBe(retentionFloor(FREE)!)
    })

    test('Pro and platform admin sites get the whole range they asked for', async () => {
      for (const account of [accounts.pro, accounts.admin]) {
        const { asked, views, range } = await stats(account)
        expect(views).toBe(8)
        expect(range.from).toBe(asked)
      }
    })
  })

  describe('10,000 events a month', () => {
    test('under 80 percent, the dashboard says nothing about the allowance', async () => {
      const page = await dashboard(accounts.free)
      expect(page).not.toContain(NEARING)
      expect(page).not.toContain(OVER)
    })

    test('from 80 percent, it shows the count against the allowance', async () => {
      await fillMonthTo(accounts.free, FREE.monthlyEvents * 0.85)
      const page = await dashboard(accounts.free)
      expect(page).toContain(`has used ${(FREE.monthlyEvents * 0.85).toLocaleString('en-US')} of the ${FREE.monthlyEvents.toLocaleString('en-US')} ${NEARING}`)
    })

    test('past it, an event is still recorded and the dashboard says so', async () => {
      await fillMonthTo(accounts.free, FREE.monthlyEvents + 1)
      const before = await pageViews(accounts.free.site)

      const beacon = await app.ask('POST', '/collect', {
        json: { s: accounts.free.site, u: `https://freeone-${RUN}.example.test/after-the-allowance` },
        headers: { 'user-agent': BROWSER },
      })
      expect(beacon.status, beacon.text.slice(0, 200)).toBeLessThan(300)
      expect(await pageViews(accounts.free.site)).toBe(before + 1)

      const page = await dashboard(accounts.free)
      expect(page).toContain(OVER)
      expect(page).toContain('Upgrade to Pro for unlimited events.')
    })

    test('Pro and platform admin accounts past 10,000 see no prompt', async () => {
      for (const account of [accounts.pro, accounts.admin]) {
        await fillMonthTo(account, FREE.monthlyEvents + 1)
        const page = await dashboard(account)
        expect(page).not.toContain(NEARING)
        expect(page).not.toContain(OVER)
      }
    })
  })

  describe('pruning', () => {
    const floor = retentionFloor(FREE)!

    test('the scheduled job only counts while FREE_RETENTION_PRUNE_FROM is unset', async () => {
      // Run for real, not --dry-run: the start date alone holds the delete back.
      const job = await app.run(['scripts/analytics/prune.ts'])
      expect(job.code, job.output.slice(-600)).toBe(0)
      expect(job.output).toContain('counting only')
      expect(job.output).toContain('[free-retention] would delete 3 from page_views')
      expect(job.output).not.toContain('[free-retention] deleted')
      for (const key of ['free', 'pro', 'admin'] as const)
        expect(await pageViews(accounts[key].site, floor)).toBe(3)
    })

    test('a self-hosted install has no Free pass at all', async () => {
      const job = await app.run(['scripts/analytics/prune.ts', '--dry-run'], { STRIPE_SECRET_KEY: '' })
      expect(job.code, job.output.slice(-600)).toBe(0)
      expect(job.output).not.toContain('[free-retention]')
    })

    test('once it starts, only Free rows past the window go', async () => {
      const recent = await pageViews(accounts.free.site) - 3
      const removed = await pruneOlderThan(app.sql, floor, { label: 'free-retention', dryRun: false, sitesSql: freeSiteIdsSql(), log: () => {} })

      // Three page views and the three sessions they belonged to.
      expect(removed).toBe(6)
      expect(await pageViews(accounts.free.site, floor)).toBe(0)
      expect(await pageViews(accounts.free.site)).toBe(recent)
      const sessions = await app.sql.unsafe('SELECT COUNT(*)::int AS n FROM sessions WHERE site_id = $1 AND started_at < $2', [accounts.free.site, floor]) as { n: number }[]
      expect(sessions[0]?.n).toBe(0)
      for (const key of ['pro', 'admin'] as const)
        expect(await pageViews(accounts[key].site, floor)).toBe(3)
    })
  })
})

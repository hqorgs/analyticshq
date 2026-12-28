/**
 * The Free plan's history window and monthly events (hqorgs/analyticshq#50).
 *
 * The rules are pure (app/Analytics/retention.ts, usage.ts) and tested
 * directly. Where they are applied, in the report handlers, the dashboard and
 * the prune job, is covered by checks on the source, the way entitlements.test.ts
 * covers its gates.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clampWindow, freePruneActive, freeSiteIdsSql, retentionFloor, retentionNotice } from '../../app/Analytics/retention'
import { eventUsage, monthStart, usageNotice } from '../../app/Analytics/usage'
import { DEFAULT_PLAN, FREE_RETENTION_PRUNE_FROM, PAID_PLAN, PLAN_LIMITS, SELF_HOSTED_LIMITS } from '../../config/plans'

const ROOT = join(import.meta.dir, '../..')
const code = (p: string) => readFileSync(join(ROOT, p), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

const FREE = PLAN_LIMITS[DEFAULT_PLAN]!
const PRO = PLAN_LIMITS[PAID_PLAN]!
// A fixed instant, never "now": 2027-03-15 14:30 UTC.
const NOW = new Date('2027-03-15T14:30:00.000Z')

describe('the history window', () => {
  test('free reaches back 30 whole days before today, in UTC', () => {
    expect(retentionFloor(FREE, NOW)).toBe('2027-02-13T00:00:00.000Z')
  })

  test('pro and self-hosted have no floor', () => {
    expect(retentionFloor(PRO, NOW)).toBeNull()
    expect(retentionFloor(SELF_HOSTED_LIMITS, NOW)).toBeNull()
  })

  test('the floor holds still through the day', () => {
    expect(retentionFloor(FREE, new Date('2027-03-15T00:00:01.000Z'))).toBe(retentionFloor(FREE, new Date('2027-03-15T23:59:59.000Z')))
  })

  test('the Last 30 days preset always fits, so it never shows the notice', () => {
    const from = new Date(NOW.getTime() - 30 * 864e5).toISOString()
    expect(clampWindow({ from, to: NOW.toISOString() }, retentionFloor(FREE, NOW)).clamped).toBe(false)
  })

  test('a longer range starts at the floor, and says it was cut', () => {
    const asked = { from: '2026-12-15T14:30:00.000Z', to: NOW.toISOString() }
    expect(clampWindow(asked, retentionFloor(FREE, NOW))).toEqual({ from: '2027-02-13T00:00:00.000Z', to: asked.to, clamped: true })
  })

  test('a range entirely before the floor becomes empty, not inverted', () => {
    const w = clampWindow({ from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' }, retentionFloor(FREE, NOW))
    expect(w.from).toBe(w.to)
    expect(w.clamped).toBe(true)
  })

  test('no floor leaves the window alone', () => {
    const asked = { from: '2020-01-01T00:00:00.000Z', to: NOW.toISOString() }
    expect(clampWindow(asked, null)).toEqual({ ...asked, clamped: false })
  })

  test('the notice names the window and has no dashes', () => {
    expect(retentionNotice(30)).toContain('30 days')
    expect(retentionNotice(30)).not.toMatch(/[\u2013\u2014]/)
  })
})

describe('pruning waits for its start date', () => {
  test('ships with no start date, so nothing is deleted on deploy', () => {
    expect(FREE_RETENTION_PRUNE_FROM).toBeNull()
    expect(freePruneActive(NOW)).toBe(false)
  })

  test('starts on the day set, not before', () => {
    expect(freePruneActive(new Date('2027-03-14T23:59:59.000Z'), '2027-03-15')).toBe(false)
    expect(freePruneActive(NOW, '2027-03-15')).toBe(true)
    expect(freePruneActive(NOW, '2027-01-01')).toBe(true)
  })

  test('a malformed date never starts it', () => {
    expect(freePruneActive(NOW, '15/03/2027')).toBe(false)
    expect(freePruneActive(NOW, '')).toBe(false)
  })

  test('the job counts instead of deleting until then', () => {
    const prune = code('scripts/analytics/prune.ts')
    expect(prune).toContain('const live = freePruneActive()')
    expect(prune).toMatch(/dryRun: dryRun \|\| !live/)
    expect(prune).toMatch(/if \(billingEnabled\(\)\)/)
  })

  test('the Free sites are chosen the way planForUser chooses them', () => {
    const sql = freeSiteIdsSql()
    expect(sql).toContain('is_platform_admin IS NOT TRUE')
    expect(sql).toContain('LEFT JOIN users')
    expect(sql).toMatch(/provider_status IN \('active', 'trialing'\)/)
    expect(sql).toContain('sub.type = \'default\'')
    expect(sql).not.toContain('ends_at')
  })
})

describe('monthly events', () => {
  test('the month starts on the 1st in UTC', () => {
    expect(monthStart(NOW)).toBe('2027-03-01T00:00:00.000Z')
  })

  test('under 80 percent says nothing', () => {
    const u = eventUsage(7_999, FREE)
    expect(u).toEqual({ used: 7_999, limit: 10_000, nearing: false, over: false })
    expect(usageNotice(u)).toBe('')
  })

  test('nearing the allowance shows the count', () => {
    const u = eventUsage(8_000, FREE)
    expect(u.nearing).toBe(true)
    expect(u.over).toBe(false)
    expect(usageNotice(u)).toContain('8,000 of the 10,000')
  })

  test('past it, the prompt says nothing was dropped', () => {
    const u = eventUsage(10_001, FREE)
    expect(u.over).toBe(true)
    expect(usageNotice(u)).toContain('still recorded')
    expect(usageNotice(u)).not.toMatch(/[\u2013\u2014]/)
  })

  test('exactly the allowance is not over it', () => {
    expect(eventUsage(10_000, FREE).over).toBe(false)
  })

  test('pro and self-hosted have no allowance and no prompt', () => {
    for (const limits of [PRO, SELF_HOSTED_LIMITS]) {
      const u = eventUsage(5_000_000, limits)
      expect(u.limit).toBeNull()
      expect(usageNotice(u)).toBe('')
    }
  })

  test('a bad count reads as zero', () => {
    expect(eventUsage(Number.NaN, FREE).used).toBe(0)
    expect(eventUsage(-4, FREE).used).toBe(0)
  })
})

describe('where the limits apply', () => {
  const http = code('app/Analytics/http.ts')

  test('every report handler uses the plan-aware window', () => {
    // The only callers left are the two helpers that wrap them.
    expect(http.match(/= window\(request\)/g) ?? []).toHaveLength(0)
    expect((http.match(/await siteWindow\(request, siteId\)/g) ?? []).length).toBeGreaterThanOrEqual(14)
    expect((http.match(/await siteWidgetWindow\(request, site\.siteId\)/g) ?? []).length).toBe(3)
  })

  test('funnels are held to the window too', () => {
    expect(http).toMatch(/clampWindow\(\{ from: from\.toISOString\(\), to: to\.toISOString\(\) \}, await siteRetentionFloor/)
  })

  test('ingest never counts or checks the allowance', () => {
    const start = http.indexOf('export async function collect(')
    const end = http.indexOf('\nhandlers.', start)
    const collect = http.slice(start, end)
    expect(collect).not.toMatch(/countAccountEvents|eventUsage|monthlyEvents|planFor/)
  })

  test('the dashboard clamps its own range and shows both notices', () => {
    const dash = readFileSync(join(ROOT, 'resources/views/dashboard.stx'), 'utf8')
    expect(dash).toContain('const span = clampWindow({ from, to }, floor)')
    expect(dash).toContain('{{ historyNotice }}')
    expect(dash).toContain('{{ eventsNotice }}')
    expect(dash).toMatch(/viewGranted && !shareMode && Number\.isFinite\(allowance\)/)
  })
})

/**
 * Events an account recorded this month, against its plan's monthly allowance
 * (hqorgs/analyticshq#50).
 *
 * Counted when a page that shows it loads, never on ingest. `/collect` runs on
 * every page view of every customer site, and a count or a counter write there
 * would cost every beacon to serve a number a few people look at. So the
 * allowance is soft by design: an account past it keeps every event, and the
 * dashboard says so and offers the upgrade. Dropping events would corrupt the
 * customer's data, and refusing them would break their site's tracking.
 *
 * An event is a page view or a custom event. Web Vitals samples are a
 * measurement attached to a page view, so counting them would bill one visit
 * several times; conversions are derived from events already counted.
 */
import type { PlanLimits } from '../../config/plans'
import { db } from '@stacksjs/database'
import { isUnlimited } from '../../config/plans'

/** The first instant of this calendar month in UTC, as an ISO string. */
export function monthStart(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
}

/** Where an account stands against its monthly allowance. */
export interface EventUsage {
  used: number
  /** The allowance, or null when the plan has none. */
  limit: number | null
  /** At or past 80 percent of the allowance. */
  nearing: boolean
  /** Past the allowance. */
  over: boolean
}

/**
 * Put a count against a plan. `used` may be a capped count (see
 * `countAccountEvents`): it only has to be exact up to the allowance.
 */
export function eventUsage(used: number, limits: Pick<PlanLimits, 'monthlyEvents'>): EventUsage {
  const count = Number.isFinite(used) && used > 0 ? Math.trunc(used) : 0
  if (isUnlimited(limits.monthlyEvents))
    return { used: count, limit: null, nearing: false, over: false }
  const limit = limits.monthlyEvents
  return { used: count, limit, nearing: count >= limit * 0.8, over: count > limit }
}

/** The sentence the dashboard shows, or '' when there is nothing to say. */
export function usageNotice(usage: EventUsage): string {
  if (usage.limit == null)
    return ''
  const limit = usage.limit.toLocaleString('en-US')
  if (usage.over)
    return `This account is past the ${limit} events Free includes this month. Every event is still recorded. Upgrade to Pro for unlimited events.`
  if (usage.nearing)
    return `This account has used ${usage.used.toLocaleString('en-US')} of the ${limit} events Free includes this month. Upgrade to Pro for unlimited events.`
  return ''
}

/**
 * Page views plus custom events this month across every site `userId` owns.
 *
 * Each table is counted only up to `cap` rows, so an account far past its
 * allowance costs no more to count than one just past it: the answer only has
 * to say "over". Both tables are read through their (site_id, timestamp)
 * indexes. A failed query reads as zero, which shows no prompt rather than a
 * wrong one.
 */
export async function countAccountEvents(userId: number, cap: number, now: Date = new Date()): Promise<number> {
  const since = monthStart(now)
  const limit = Math.max(1, Math.trunc(cap) + 1)
  let total = 0
  for (const table of ['page_views', 'custom_events']) {
    const rows = await db.unsafe(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT 1 FROM ${table}
         WHERE site_id IN (SELECT id FROM sites WHERE owner_id = $1) AND timestamp >= $2
         LIMIT $3
       ) capped`,
      [userId, since, limit],
    ).catch(() => []) as Array<{ n: number }>
    total += Number(rows?.[0]?.n ?? 0)
  }
  return total
}

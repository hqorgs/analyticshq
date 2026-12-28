/**
 * How far back a plan's reports reach (hqorgs/analyticshq#50).
 *
 * Free keeps 30 days. The rule is applied to the window a report asks for,
 * not to the rows on disk, so it holds from the moment it ships: a Free site
 * that still has older rows (because pruning has not started, or because they
 * were imported) does not show them. The prune job removes them later, on the
 * date set in config/plans.ts.
 *
 * Pure: the caller resolves the plan and passes its limits in.
 */
import type { PlanLimits } from '../../config/plans'
import { FREE_RETENTION_PRUNE_FROM, isUnlimited } from '../../config/plans'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The oldest instant a plan's reports may include, as an ISO string, or null
 * when the plan keeps everything.
 *
 * Today plus the `days` whole days before it, counted from the start of today
 * in UTC rather than from this instant. So the "Last 30 days" preset always
 * fits inside Free's window, a report does not lose an hour of its first day
 * every hour, and two requests a minute apart agree on the same floor.
 */
export function retentionFloor(limits: Pick<PlanLimits, 'retentionDays'>, now: Date = new Date()): string | null {
  const days = limits.retentionDays
  if (isUnlimited(days) || !Number.isFinite(days) || days <= 0)
    return null
  const startOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return new Date(startOfToday - Math.trunc(days) * DAY_MS).toISOString()
}

/** A report window after the plan's floor has been applied. */
export interface ClampedWindow {
  from: string
  to: string
  /** True when the floor moved `from`, so the reader is shown less than they asked for. */
  clamped: boolean
}

/**
 * Pull a window's start up to the floor. A window that ends before the floor
 * collapses to an empty one at its own end (`from === to`), so it returns no
 * rows instead of an inverted range some queries would read as unbounded.
 *
 * ISO strings compare correctly as strings, which is how every table here
 * stores its timestamps.
 */
export function clampWindow(window: { from: string, to: string }, floor: string | null): ClampedWindow {
  if (!floor || window.from >= floor)
    return { from: window.from, to: window.to, clamped: false }
  if (window.to < floor)
    return { from: window.to, to: window.to, clamped: true }
  return { from: floor, to: window.to, clamped: true }
}

/**
 * Whether the prune job may delete Free rows today. False until the start date
 * in config/plans.ts is set and reached; see `FREE_RETENTION_PRUNE_FROM`.
 */
export function freePruneActive(now: Date = new Date(), startDay: string | null = FREE_RETENTION_PRUNE_FROM): boolean {
  if (!startDay || !/^\d{4}-\d{2}-\d{2}$/.test(startDay))
    return false
  return now.toISOString().slice(0, 10) >= startDay
}

/** The sentence shown when a report was cut short by the plan's window. */
export function retentionNotice(days: number): string {
  return `Free includes the last ${days} days of history. Upgrade to Pro to see further back.`
}

/**
 * SQL selecting the ids of sites on the Free plan, for the prune job.
 *
 * The same answer `planForUser()` gives, in one statement: a site is Free when
 * its owner is not a platform admin and has no active or trialing default
 * subscription, or when it has no owner at all (a row `/collect` created for a
 * site nobody has claimed). Like `userIsPro()`, `ends_at` is ignored, so a
 * customer who canceled keeps Pro's history until the period they paid for
 * actually ends.
 */
export function freeSiteIdsSql(): string {
  return `SELECT s.id FROM sites s
    LEFT JOIN users u ON u.id = s.owner_id
    WHERE u.is_platform_admin IS NOT TRUE
      AND NOT EXISTS (
        SELECT 1 FROM subscriptions sub
        WHERE sub.user_id = s.owner_id
          AND sub.type = 'default'
          AND sub.provider_status IN ('active', 'trialing')
      )`
}

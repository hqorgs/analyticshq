/**
 * Retention purge — delete analytics rows older than the retention window.
 *
 *   ANALYTICSHQ_RETENTION_DAYS=395 bun scripts/analytics/prune.ts [--dry-run]
 *
 * Scheduled to run daily (see app/Scheduler.ts). With `ANALYTICSHQ_RETENTION_DAYS`
 * unset or 0, retention is DISABLED and nothing is deleted — data is kept
 * indefinitely until an operator opts in to a window. Visitor rows are already
 * pseudonymous (24h-rotating hash, no stored IP), so this is data-minimisation,
 * not erasure of personal data. See issue #4.
 *
 * Timestamps are stored as ISO-8601 varchars, which sort lexicographically, so a
 * plain `"<column>" < cutoff` compare selects exactly the expired rows.
 */
import privacy from '../../config/privacy'
import { freePruneActive, freeSiteIdsSql, retentionFloor } from '../../app/Analytics/retention'
import { purgeSaltsQuery } from '../../app/Analytics/salt-purge'
import { billingEnabled, DEFAULT_PLAN, FREE_RETENTION_PRUNE_FROM, PLAN_LIMITS } from '../../config/plans'
import { connect, log, parseArgs, retentionCutoff, retentionDays } from './lib'

// Each table with the column that dates its rows, and whether that column holds
// a full ISO timestamp or a bare YYYY-MM-DD.
//
// The distinction matters for the compare: an ISO timestamp sorts correctly
// against the ISO cutoff, but a date-only column would compare "2026-08-17"
// against "2026-08-17T09:00:00.000Z" and delete the cutoff DAY as well, since
// the shorter string sorts first. Date-granular tables are compared against the
// date part alone.
const TABLES: [table: string, column: string, granularity?: 'date'][] = [
  // Delete child rows before sessions so foreign keys (`*_session_id_fk`) never fail.
  ['conversions', 'timestamp'],
  ['custom_events', 'timestamp'],
  ['page_views', 'timestamp'],
  // One row per metric per page view, so this is the highest-volume table here
  // and the one retention matters most for (#41).
  ['web_vitals', 'timestamp'],
  // NOT visitor-level (#25). Search Console rows describe searches, not visits,
  // and carry no visitor dimension - so pruning them is volume management, not
  // the data-minimisation the tables above are here for.
  ['search_queries', 'date', 'date'],
  ['sessions', 'started_at'],
]

const args = parseArgs()
const dryRun = args['dry-run'] === true
const days = retentionDays()
const cutoff = retentionCutoff(days)

const sql = connect()

// Expired visitor salts go first, and whether or not event retention is on.
// Deleting a salt is what makes the ids hashed with it unlinkable to anyone,
// which is the privacy claim, so it cannot depend on an optional setting.
// Nothing ran this before: production held every salt since the table existed.
{
  const { sql: purge, params } = purgeSaltsQuery(new Date(), privacy.saltRetentionDays, privacy.maxVisitorWindowDays)
  if (dryRun) {
    const rows = await sql.unsafe(`SELECT COUNT(*)::int AS n FROM visitor_salts vs WHERE ${purge.slice(purge.indexOf('vs.salt_date'))}`, params)
    log(`[salts] would delete ${rows[0]?.n ?? 0} expired visitor salts`)
  }
  else {
    const res = await sql.unsafe(`${purge} RETURNING 1`, params)
    log(`[salts] deleted ${Array.isArray(res) ? res.length : 0} expired visitor salts`)
  }
}

const DELETE_BATCH_SIZE = 10_000

/**
 * Delete (or, in a dry run, count) every row older than `cutoff`, table by
 * table, optionally only for the sites `sitesSql` selects. Returns the total.
 */
async function pruneOlderThan(cutoff: string, opts: { label: string, dryRun: boolean, sitesSql?: string }): Promise<number> {
  const { label, dryRun: countOnly, sitesSql } = opts
  const siteScope = sitesSql ? ` AND site_id IN (${sitesSql})` : ''
  let total = 0
  for (const [table, column, granularity] of TABLES) {
    let n = 0
    const bound = granularity === 'date' ? cutoff.slice(0, 10) : cutoff
    const whereClause = table === 'sessions'
      ? `"${column}" < $1${siteScope} AND NOT EXISTS (SELECT 1 FROM page_views pv WHERE pv.session_id = sessions.id) AND NOT EXISTS (SELECT 1 FROM custom_events ce WHERE ce.session_id = sessions.id) AND NOT EXISTS (SELECT 1 FROM conversions cv WHERE cv.session_id = sessions.id)`
      : `"${column}" < $1${siteScope}`
    if (countOnly) {
      const rows = await sql.unsafe(`SELECT COUNT(*)::int AS n FROM "${table}" WHERE ${whereClause}`, [bound])
      n = rows[0]?.n ?? 0
    }
    else {
      // Delete in bounded ctid chunks and return only an integer count so
      // pruning millions of rows never streams millions of objects into Bun heap
      // or holds a single massive WAL/lock transaction on shared Postgres.
      while (true) {
        const res = await sql.unsafe(
          `WITH doomed AS (
             SELECT ctid FROM "${table}" WHERE ${whereClause} LIMIT ${DELETE_BATCH_SIZE}
           ), del AS (
             DELETE FROM "${table}" WHERE ctid IN (SELECT ctid FROM doomed) RETURNING 1
           )
           SELECT COUNT(*)::int AS n FROM del`,
          [bound],
        )
        const removed = Number(res?.[0]?.n ?? 0)
        n += removed
        if (removed < DELETE_BATCH_SIZE)
          break
      }
    }
    total += n
    log(`[${label}] ${countOnly ? 'would delete' : 'deleted'} ${n} from ${table}`)
  }
  log(`[${label}] ${countOnly ? 'would delete' : 'deleted'} ${total} rows total`)
  return total
}

// The Free plan's history window (hqorgs/analyticshq#50). Only where billing
// is on: a self-hosted install has no plans, and its own retention setting
// below is the only one that applies. Reports already stop at this window; the
// rows themselves go only from FREE_RETENTION_PRUNE_FROM on (config/plans.ts),
// and until then this logs what it would delete.
if (billingEnabled()) {
  const freeCutoff = retentionFloor(PLAN_LIMITS[DEFAULT_PLAN]!)
  if (freeCutoff) {
    const live = freePruneActive()
    if (!live)
      log(`[free-retention] pruning starts ${FREE_RETENTION_PRUNE_FROM ?? 'once FREE_RETENTION_PRUNE_FROM is set in config/plans.ts'}; counting only`)
    log(`[free-retention] Free sites keep rows from ${freeCutoff}`)
    await pruneOlderThan(freeCutoff, { label: 'free-retention', dryRun: dryRun || !live, sitesSql: freeSiteIdsSql() })
  }
}

if (!cutoff) {
  log('[retention] ANALYTICSHQ_RETENTION_DAYS unset or 0 — retention disabled, no events pruned.')
  await sql.end()
  process.exit(0)
}

log(`[retention] keeping ${days} days; ${dryRun ? 'would delete' : 'deleting'} rows older than ${cutoff}`)
await pruneOlderThan(cutoff, { label: 'retention', dryRun })
await sql.end()

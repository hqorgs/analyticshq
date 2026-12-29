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
 * Which tables, and how a row is judged expired, live in app/Analytics/prune.ts.
 */
import privacy from '../../config/privacy'
import { pruneOlderThan } from '../../app/Analytics/prune'
import { freePruneActive, freeSiteIdsSql, retentionFloor } from '../../app/Analytics/retention'
import { purgeSaltsQuery } from '../../app/Analytics/salt-purge'
import { billingEnabled, DEFAULT_PLAN, FREE_RETENTION_PRUNE_FROM, PLAN_LIMITS } from '../../config/plans'
import { connect, log, parseArgs, retentionCutoff, retentionDays } from './lib'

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
    await pruneOlderThan(sql, freeCutoff, { label: 'free-retention', dryRun: dryRun || !live, sitesSql: freeSiteIdsSql(), log })
  }
}

if (!cutoff) {
  log('[retention] ANALYTICSHQ_RETENTION_DAYS unset or 0 — retention disabled, no events pruned.')
  await sql.end()
  process.exit(0)
}

log(`[retention] keeping ${days} days; ${dryRun ? 'would delete' : 'deleting'} rows older than ${cutoff}`)
await pruneOlderThan(sql, cutoff, { label: 'retention', dryRun, log })
await sql.end()

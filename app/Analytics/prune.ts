/**
 * Deleting analytics rows older than a cutoff, for the daily prune job
 * (scripts/analytics/prune.ts).
 *
 * Lives here rather than in the script so the delete itself can be run against
 * a disposable database in tests/feature/free-limits.test.ts. The script
 * decides WHEN to delete and for WHICH sites; this only does what it is told.
 *
 * Timestamps are stored as ISO-8601 varchars, which sort lexicographically, so a
 * plain `"<column>" < cutoff` compare selects exactly the expired rows.
 */

/** The slice of a SQL client this needs: `Bun.SQL` and `db` both have it. */
export interface PruneSql {
  unsafe: (query: string, params?: unknown[]) => Promise<unknown>
}

// Each table with the column that dates its rows, and whether that column holds
// a full ISO timestamp or a bare YYYY-MM-DD.
//
// The distinction matters for the compare: an ISO timestamp sorts correctly
// against the ISO cutoff, but a date-only column would compare "2026-08-17"
// against "2026-08-17T09:00:00.000Z" and delete the cutoff DAY as well, since
// the shorter string sorts first. Date-granular tables are compared against the
// date part alone.
export const PRUNE_TABLES: [table: string, column: string, granularity?: 'date'][] = [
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

const DELETE_BATCH_SIZE = 10_000

export interface PruneOptions {
  /** Prefix for each log line, e.g. `free-retention`. */
  label: string
  /** Count what would go instead of deleting it. */
  dryRun: boolean
  /** SQL selecting the site ids to prune, or every site when omitted. */
  sitesSql?: string
  log: (message: string) => void
}

/**
 * Delete (or, in a dry run, count) every row older than `cutoff`, table by
 * table, optionally only for the sites `sitesSql` selects. Returns the total.
 *
 * A session goes only once nothing still points at it, so a session that
 * started before the cutoff but has a page view after it is kept.
 */
export async function pruneOlderThan(sql: PruneSql, cutoff: string, opts: PruneOptions): Promise<number> {
  const { label, dryRun: countOnly, sitesSql, log } = opts
  const siteScope = sitesSql ? ` AND site_id IN (${sitesSql})` : ''
  let total = 0
  for (const [table, column, granularity] of PRUNE_TABLES) {
    let n = 0
    const bound = granularity === 'date' ? cutoff.slice(0, 10) : cutoff
    const whereClause = table === 'sessions'
      ? `"${column}" < $1${siteScope} AND NOT EXISTS (SELECT 1 FROM page_views pv WHERE pv.session_id = sessions.id) AND NOT EXISTS (SELECT 1 FROM custom_events ce WHERE ce.session_id = sessions.id) AND NOT EXISTS (SELECT 1 FROM conversions cv WHERE cv.session_id = sessions.id)`
      : `"${column}" < $1${siteScope}`
    if (countOnly) {
      const rows = await sql.unsafe(`SELECT COUNT(*)::int AS n FROM "${table}" WHERE ${whereClause}`, [bound]) as { n?: number }[]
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
        ) as { n?: number }[]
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

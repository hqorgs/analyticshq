/**
 * Who hears about a site (hqorgs/analyticshq#47).
 *
 * Everyone who can reach a site gets its digest and its email alerts: the
 * owner and every accepted member. An invitation nobody has redeemed is not a
 * member yet, so it gets nothing. Each person can switch either off for
 * themselves, per site, and only for themselves: one site's owner cannot
 * unsubscribe somebody else, and one person on five sites does not have to
 * choose all or nothing.
 *
 * Both default to on. A preference row exists only once someone changes one,
 * so a site with no rows behaves as if everyone said yes.
 *
 * Alerts keep their own recipient list too (app/Analytics/alerts.ts). That
 * list is for addresses outside the team, an on-call inbox or a client, and
 * whatever it names is still sent to. The team is added to it, never instead
 * of it, and an address on both gets one email.
 */
import { db } from '@stacksjs/database'

export type NotificationKind = 'digest' | 'alerts'

export const NOTIFICATION_KINDS: readonly NotificationKind[] = ['digest', 'alerts'] as const

/** One person's switches for one site. */
export interface NotificationPrefs {
  digest: boolean
  alerts: boolean
}

export const DEFAULT_PREFS: NotificationPrefs = { digest: true, alerts: true }

type Row = Record<string, unknown>
type Query = (sql: string, params: unknown[]) => Promise<Row[]>

const run: Query = async (sql, params) => (await db.unsafe(sql, params)) as Row[]

function truthy(value: unknown, fallback: boolean): boolean {
  if (value == null)
    return fallback
  return value === true || value === 't' || value === 1 || value === 'true'
}

/** Normalize an address for comparison: trimmed and lowercased. */
export function emailKey(address: string): string {
  return address.trim().toLowerCase()
}

/**
 * The addresses an alert goes to: its own list first, then the team, with
 * every address once. Order is kept so the first recipient is the one the
 * alert was configured with.
 */
export function mergeRecipients(explicit: readonly string[], team: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const address of [...explicit, ...team]) {
    if (typeof address !== 'string' || !address.includes('@'))
      continue
    const key = emailKey(address)
    if (seen.has(key))
      continue
    seen.add(key)
    out.push(address.trim())
  }
  return out
}

/**
 * The SQL for everyone on a site who wants this kind of email: the owner and
 * each accepted member, minus anyone who switched it off. The kind is a column
 * name, so it is checked against the two known ones before it is used.
 */
export function teamRecipientsSql(kind: NotificationKind): string {
  if (!NOTIFICATION_KINDS.includes(kind))
    throw new Error(`unknown notification kind: ${String(kind)}`)
  return `SELECT DISTINCT u.id, u.email
    FROM (
      SELECT owner_id AS user_id FROM sites WHERE id = $1 AND owner_id IS NOT NULL
      UNION
      SELECT user_id FROM site_members WHERE site_id = $1
    ) team
    JOIN users u ON u.id = team.user_id
    LEFT JOIN site_notification_prefs p ON p.site_id = $1 AND p.user_id = team.user_id
    WHERE u.email IS NOT NULL AND u.email <> ''
      AND COALESCE(p.${kind}, true)
    ORDER BY u.id`
}

/** Everyone on a site who wants this kind of email, by address. */
export async function teamRecipients(siteId: string, kind: NotificationKind, query: Query = run): Promise<string[]> {
  const rows = await query(teamRecipientsSql(kind), [String(siteId)])
  return rows.map(r => String(r.email ?? '')).filter(e => e.includes('@'))
}

/** One person's switches for one site, defaults filled in. */
export async function preferencesFor(siteId: string, userId: number, query: Query = run): Promise<NotificationPrefs> {
  const rows = await query(
    `SELECT digest, alerts FROM site_notification_prefs WHERE site_id = $1 AND user_id = $2 LIMIT 1`,
    [String(siteId), userId],
  ).catch(() => [])
  const row = rows[0]
  return {
    digest: truthy(row?.digest, DEFAULT_PREFS.digest),
    alerts: truthy(row?.alerts, DEFAULT_PREFS.alerts),
  }
}

/** Change one person's switches for one site. Fields left out keep their value. */
export async function setPreferences(siteId: string, userId: number, change: Partial<NotificationPrefs>, query: Query = run): Promise<NotificationPrefs> {
  const next = { ...(await preferencesFor(siteId, userId, query)), ...change }
  await query(
    `INSERT INTO site_notification_prefs (site_id, user_id, digest, alerts, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (site_id, user_id) DO UPDATE SET digest = EXCLUDED.digest, alerts = EXCLUDED.alerts, updated_at = NOW()`,
    [String(siteId), userId, next.digest, next.alerts],
  )
  return next
}

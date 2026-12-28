/**
 * Handing a site to another person (hqorgs/analyticshq#48).
 *
 * `sites.owner_id` decides two things at once: who may destroy the site, and
 * whose subscription the site's plan resolves from (entitlements.ts). Moving it
 * therefore moves the plan, which is why this is a two-step handover rather
 * than a field anyone can set:
 *
 * 1. The owner offers the site to someone who is already an admin on it. That
 *    person has already accepted a relationship with the site, so no second
 *    invitation flow is needed.
 * 2. The admin accepts (or declines). Only then does `owner_id` change, and the
 *    previous owner stays on as an admin, so the site is never left without
 *    someone who can run it.
 *
 * Both steps are refused when the new owner's plan would cover less than the
 * site has now. A paid site is never quietly moved onto Free: the recipient has
 * to be on a plan that keeps what the site already has before they can take it.
 *
 * The database backs this up. Migration 70 adds a foreign key from
 * `sites.owner_id` to `users` with ON DELETE RESTRICT, so deleting a user who
 * still owns a site is refused instead of leaving the site pointing at nobody.
 */
import type { PlanFeatures, PlanLimits } from '../../config/plans'
import type { ResolvedPlan } from './entitlements'
import { db } from '@stacksjs/database'
import { limitReachedMessage } from '../../config/plans'
import { planForSite, planForUser } from './entitlements'

/** The pending handover on a site, as the dashboard and the API show it. */
export interface PendingTransfer {
  toUserId: number
  email: string
  name: string | null
  requestedAt: string
}

/** What a handover would change, for the pure check below. */
export interface TransferFacts {
  /** The plan the site has now, through its current owner. */
  sitePlan: Pick<ResolvedPlan, 'plan' | 'limits' | 'features'>
  /** The plan the site would have, through the recipient. */
  recipientPlan: Pick<ResolvedPlan, 'plan' | 'limits' | 'features'>
  /** Sites the recipient already owns, not counting this one. */
  recipientOwnedSites: number
  /** People who can reach the site after the handover, not counting the owner. */
  teammatesAfter: number
}

/** Every limit and feature the plan `from` has that `to` lacks. Empty when nothing is lost. */
export function planLosses(from: Pick<ResolvedPlan, 'limits' | 'features'>, to: Pick<ResolvedPlan, 'limits' | 'features'>): string[] {
  const lost: string[] = []
  for (const key of Object.keys(from.limits) as Array<keyof PlanLimits>) {
    if (Number(to.limits[key]) < Number(from.limits[key]))
      lost.push(key)
  }
  for (const key of Object.keys(from.features) as Array<keyof PlanFeatures>) {
    if (from.features[key] === true && to.features[key] !== true)
      lost.push(key)
  }
  return lost
}

function planName(plan: string): string {
  return plan === 'self-hosted' ? 'self-hosted' : plan.charAt(0).toUpperCase() + plan.slice(1)
}

/**
 * Why this handover cannot happen, or null when it can.
 *
 * Pure, so the rule is tested directly and the endpoints only gather the facts.
 */
export function transferBlocker(facts: TransferFacts): string | null {
  const { sitePlan, recipientPlan } = facts
  if (planLosses(sitePlan, recipientPlan).length > 0) {
    return `This site is on ${planName(sitePlan.plan)} through its current owner, and the new owner is on ${planName(recipientPlan.plan)}. `
      + `The site's plan moves with ownership, so the new owner needs ${planName(sitePlan.plan)} before taking it over.`
  }
  if (facts.recipientOwnedSites + 1 > recipientPlan.limits.sites)
    return limitReachedMessage('sites', recipientPlan.limits.sites, recipientPlan.plan)
  if (facts.teammatesAfter > recipientPlan.limits.teammates)
    return limitReachedMessage('teammates', recipientPlan.limits.teammates, recipientPlan.plan)
  return null
}

type Row = Record<string, unknown>
type Query = (sql: string, params: unknown[]) => Promise<Row[]>

const run: Query = async (sql, params) => (await db.unsafe(sql, params)) as Row[]

/** The handover waiting on this site, or null. */
export async function pendingTransfer(siteId: string, query: Query = run): Promise<PendingTransfer | null> {
  const rows = await query(
    `SELECT s.pending_owner_id, s.transfer_requested_at, u.email, u.name
     FROM sites s JOIN users u ON u.id = s.pending_owner_id
     WHERE s.id = $1 LIMIT 1`,
    [String(siteId)],
  ).catch(() => [])
  const row = rows[0]
  if (!row || row.pending_owner_id == null)
    return null
  const requested = row.transfer_requested_at
  return {
    toUserId: Number(row.pending_owner_id),
    email: String(row.email ?? ''),
    name: row.name == null || String(row.name).trim() === '' ? null : String(row.name),
    requestedAt: requested instanceof Date ? requested.toISOString() : String(requested ?? ''),
  }
}

/** Is this user an admin member (not the owner) of the site? */
async function isAdminMember(siteId: string, userId: number, query: Query): Promise<boolean> {
  const rows = await query(
    `SELECT 1 FROM site_members WHERE site_id = $1 AND user_id = $2 AND role = 'admin' LIMIT 1`,
    [String(siteId), userId],
  )
  return rows.length > 0
}

/** Gather the facts for `transferBlocker` about handing this site to this user. */
async function factsFor(siteId: string, recipientId: number, query: Query): Promise<TransferFacts> {
  const [sitePlan, recipientPlan, owned, members] = await Promise.all([
    planForSite(String(siteId)),
    planForUser(recipientId),
    query(`SELECT COUNT(*)::int AS n FROM sites WHERE owner_id = $1 AND id <> $2`, [recipientId, String(siteId)]),
    query(
      `SELECT
         (SELECT COUNT(*) FROM site_members WHERE site_id = $1)::int
         + (SELECT COUNT(*) FROM site_invites WHERE site_id = $1 AND accepted_at IS NULL)::int AS n`,
      [String(siteId)],
    ),
  ])
  // The recipient's membership row goes and the previous owner's arrives, so
  // the head count is what it is now.
  return { sitePlan, recipientPlan, recipientOwnedSites: Number(owned[0]?.n ?? 0), teammatesAfter: Number(members[0]?.n ?? 0) }
}

export type TransferResult =
  | { ok: true }
  | { ok: false, status: 400 | 402 | 404 | 409, error: string }

/** Offer the site to one of its admins. The caller must already be the owner. */
export async function offerTransfer(siteId: string, ownerId: number, recipientId: number, query: Query = run): Promise<TransferResult> {
  if (recipientId === ownerId)
    return { ok: false, status: 409, error: 'You already own this site.' }
  if (!(await isAdminMember(siteId, recipientId, query)))
    return { ok: false, status: 409, error: 'Ownership can only go to someone who is already an admin on this site.' }
  const blocker = transferBlocker(await factsFor(siteId, recipientId, query))
  if (blocker)
    return { ok: false, status: 402, error: blocker }
  const rows = await query(
    `UPDATE sites SET pending_owner_id = $1, transfer_requested_at = NOW()
     WHERE id = $2 AND owner_id = $3 RETURNING id`,
    [recipientId, String(siteId), ownerId],
  )
  return rows.length ? { ok: true } : { ok: false, status: 409, error: 'This site changed hands. Reload and try again.' }
}

/** Withdraw (owner) or decline (recipient) the pending handover. */
export async function clearTransfer(siteId: string, query: Query = run): Promise<void> {
  await query(`UPDATE sites SET pending_owner_id = NULL, transfer_requested_at = NULL WHERE id = $1`, [String(siteId)])
}

/** Drop a pending handover addressed to this user, when they stop being an admin. */
export async function clearTransferTo(siteId: string, userId: number, query: Query = run): Promise<void> {
  await query(
    `UPDATE sites SET pending_owner_id = NULL, transfer_requested_at = NULL WHERE id = $1 AND pending_owner_id = $2`,
    [String(siteId), userId],
  )
}

/**
 * Take the site. Only the person it was offered to, and only while they are
 * still an admin and their plan still covers the site. There is never a moment
 * with two owners or none.
 */
export async function acceptTransfer(siteId: string, recipientId: number): Promise<TransferResult> {
  const pending = await pendingTransfer(siteId)
  if (!pending || pending.toUserId !== recipientId)
    return { ok: false, status: 404, error: 'There is no handover of this site waiting for you.' }
  if (!(await isAdminMember(siteId, recipientId, run))) {
    await clearTransferTo(siteId, recipientId)
    return { ok: false, status: 409, error: 'You are no longer an admin on this site, so the handover was withdrawn.' }
  }
  const blocker = transferBlocker(await factsFor(siteId, recipientId, run))
  if (blocker)
    return { ok: false, status: 402, error: blocker }

  // One statement, so Postgres applies all of it or none of it: the owner
  // change, the recipient's membership row going, and the previous owner
  // arriving as an admin. The row lock and the pending check in `locked` mean a
  // handover withdrawn a moment ago matches nothing and changes nothing.
  const rows = await run(
    `WITH locked AS (
       SELECT id, owner_id FROM sites
       WHERE id = $1 AND pending_owner_id = $2 AND owner_id IS NOT NULL
       FOR UPDATE
     ), moved AS (
       UPDATE sites s SET owner_id = $2, pending_owner_id = NULL, transfer_requested_at = NULL, updated_at = NOW()
       FROM locked WHERE s.id = locked.id
       RETURNING locked.owner_id AS previous_owner
     ), dropped AS (
       DELETE FROM site_members WHERE site_id = $1 AND user_id = $2 AND EXISTS (SELECT 1 FROM moved)
     ), kept AS (
       INSERT INTO site_members (site_id, user_id, role, created_at)
       SELECT $1, previous_owner, 'admin', $3 FROM moved
       ON CONFLICT (site_id, user_id) DO UPDATE SET role = 'admin'
     )
     SELECT previous_owner FROM moved`,
    [String(siteId), recipientId, new Date().toISOString()],
  )
  return rows.length
    ? { ok: true }
    : { ok: false, status: 409, error: 'This handover changed while you were accepting it. Reload and try again.' }
}

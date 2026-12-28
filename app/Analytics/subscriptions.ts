import type { SubscriptionRowLike } from './billing'
import { db } from '@stacksjs/database'

/**
 * The database half of billing (#46). The rules live in `billing.ts` and are
 * pure; these two reads are all the billing actions need from the database.
 */

/** The local subscription row the billing actions act on, with its Stripe id. */
export interface BillingRow extends SubscriptionRowLike {
  provider_id: string
}

/**
 * The account's current subscription: the newest one that is, or may again be,
 * paying, else the newest of any status so a canceled customer still sees
 * their history. `type = 'default'` is the only kind this app sells.
 *
 * Ordered rather than `LIMIT 1` alone for the reason `userIsPro()` gives: a
 * customer who canceled and came back has two rows, and the old one must not
 * win.
 */
export async function currentSubscription(userId: number): Promise<BillingRow | null> {
  const rows = await db.unsafe(
    `SELECT provider_id, provider_status, ends_at, unit_price FROM subscriptions
     WHERE user_id = $1 AND type = 'default'
     ORDER BY (provider_status IN ('active', 'trialing', 'past_due')) DESC, id DESC
     LIMIT 1`,
    [userId],
  ).catch(() => []) as BillingRow[]
  return rows?.[0] ?? null
}

/** The Stripe customer id on the user row, or '' before their first checkout. */
export async function stripeCustomerId(userId: number): Promise<string> {
  const rows = await db.unsafe(`SELECT stripe_id FROM users WHERE id = $1 LIMIT 1`, [userId])
    .catch(() => []) as Array<{ stripe_id: string | null }>
  return rows?.[0]?.stripe_id ?? ''
}

/** A positive integer user id from `request.user()`, or 0. */
export function userIdOf(user: unknown): number {
  const id = Number((user as { id?: unknown } | null)?.id)
  return Number.isInteger(id) && id > 0 ? id : 0
}

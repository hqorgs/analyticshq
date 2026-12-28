/**
 * The subscription lifecycle after checkout (hqorgs/analyticshq#46).
 *
 * Checkout starts a subscription. Everything here is what a paying customer
 * does next: see what they are on, stop it at the end of the period, change
 * their mind before that date, update the card, and download invoices.
 *
 * ## Who writes the local row
 *
 * The Stripe webhook, and only the webhook. Cancel and resume call Stripe and
 * answer from Stripe's reply; the `customer.subscription.updated` event that
 * follows writes `subscriptions`. Writing both sides here would risk a local
 * row that disagrees with Stripe if the process died between the two writes.
 *
 * ## Canceling is not canceled
 *
 * A cancel at period end leaves `provider_status` at `active` until the period
 * ends, so `userIsPro()` keeps the customer on Pro for the time they paid for.
 * The webhook records the date it stops in `ends_at`, which is what lets the
 * account page say "Pro until 3 February" without asking Stripe on every load.
 *
 * Everything below is pure, so the states and transitions are tested without a
 * database or a Stripe account.
 */
import { subscriptionPeriod } from '@stacksjs/payments'

/** The statuses that keep a subscription manageable: it is, or may again be, paying. */
export const MANAGEABLE_STATUSES = ['active', 'trialing', 'past_due'] as const

/** What the account page shows for a plan. */
export type BillingStatus = 'free' | 'active' | 'trialing' | 'canceling' | 'past_due' | 'canceled'

/** The fields of a Stripe subscription this module reads. */
export interface SubscriptionLike {
  id: string
  status: string
  cancel_at_period_end?: boolean | null
  cancel_at?: number | null
  current_period_end?: number
  items?: { data?: Array<{ current_period_end?: number, price?: { unit_amount?: number | null, currency?: string, recurring?: { interval?: string } | null } | null }> }
}

/** A subscription as the account page and the billing API describe it. */
export interface BillingSummary {
  status: BillingStatus
  /** When the current period ends: the renewal date, or the last day of a canceling plan. */
  periodEnd: string | null
  /** Set only while canceling: the moment Pro stops. */
  endsAt: string | null
  interval: 'month' | 'year' | null
  /** Minor units, e.g. 1900 for $19.00. */
  amount: number | null
  currency: string | null
}

function isoFromUnix(seconds: number | null | undefined): string | null {
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : null
}

/**
 * When a subscription stops, or null while it renews.
 *
 * Stripe has two ways to say it: `cancel_at_period_end` (the portal and our own
 * cancel use this) and an explicit `cancel_at`. Either one means the plan has
 * an end, and that end is what `ends_at` stores.
 */
export function endsAtFor(sub: SubscriptionLike): string | null {
  if (sub.status === 'canceled')
    return null
  if (typeof sub.cancel_at === 'number' && sub.cancel_at > 0)
    return isoFromUnix(sub.cancel_at)
  if (sub.cancel_at_period_end)
    return subscriptionPeriod(sub).end
  return null
}

/** The status the page shows, from Stripe's status and whether it is set to end. */
export function statusFor(sub: SubscriptionLike): BillingStatus {
  if (sub.status === 'canceled' || sub.status === 'incomplete_expired' || sub.status === 'unpaid')
    return 'canceled'
  if (sub.status === 'past_due')
    return 'past_due'
  if (sub.status !== 'active' && sub.status !== 'trialing')
    return 'free'
  if (endsAtFor(sub))
    return 'canceling'
  return sub.status === 'trialing' ? 'trialing' : 'active'
}

/** A Stripe subscription, summarised for the account page. */
export function summarizeSubscription(sub: SubscriptionLike): BillingSummary {
  const price = sub.items?.data?.[0]?.price
  const interval = price?.recurring?.interval
  return {
    status: statusFor(sub),
    periodEnd: subscriptionPeriod(sub).end,
    endsAt: endsAtFor(sub),
    interval: interval === 'month' || interval === 'year' ? interval : null,
    amount: typeof price?.unit_amount === 'number' ? price.unit_amount : null,
    currency: price?.currency ?? null,
  }
}

/** The row the webhook keeps in `subscriptions`. */
export interface SubscriptionRowLike {
  provider_status: string | null
  ends_at: string | Date | null
  unit_price?: number | null
}

/**
 * The account page's summary from the local row alone, for when Stripe is not
 * asked: no row is Free, and a row that has an end date is canceling.
 */
export function summarizeRow(row: SubscriptionRowLike | null | undefined): BillingSummary {
  const none: BillingSummary = { status: 'free', periodEnd: null, endsAt: null, interval: null, amount: null, currency: null }
  if (!row)
    return none
  const endsAt = row.ends_at ? new Date(row.ends_at).toISOString() : null
  const amount = typeof row.unit_price === 'number' ? row.unit_price : null
  switch (row.provider_status) {
    case 'active':
    case 'trialing':
      return { ...none, status: endsAt ? 'canceling' : row.provider_status === 'trialing' ? 'trialing' : 'active', endsAt, periodEnd: endsAt, amount }
    case 'past_due':
      return { ...none, status: 'past_due', amount }
    case 'canceled':
      return { ...none, status: 'canceled' }
    default:
      return none
  }
}

/** Which of cancel and resume make sense now. The page and the API both ask this. */
export function allowedActions(status: BillingStatus): { cancel: boolean, resume: boolean, portal: boolean } {
  return {
    cancel: status === 'active' || status === 'trialing' || status === 'past_due',
    resume: status === 'canceling',
    // The portal holds the card and every invoice, so anyone who has ever paid
    // has a reason to open it, a canceled customer included.
    portal: status !== 'free',
  }
}

/** A short line under the plan name: when it renews or when it ends. */
export function statusLine(summary: BillingSummary, locale = 'en-US'): string {
  const date = (iso: string | null) => iso
    ? new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    : ''
  switch (summary.status) {
    case 'active':
      return summary.periodEnd ? `Renews on ${date(summary.periodEnd)}.` : 'Renews automatically.'
    case 'trialing':
      return summary.periodEnd ? `Trial ends on ${date(summary.periodEnd)}.` : 'Trial in progress.'
    case 'canceling':
      return summary.endsAt ? `Canceled. Pro stays on until ${date(summary.endsAt)}, then the account moves to Free.` : 'Canceled. Pro stays on until the end of this period.'
    case 'past_due':
      return 'The last payment failed. Update the card to keep Pro.'
    case 'canceled':
      return 'Your Pro plan has ended. Past invoices are still available.'
    default:
      return ''
  }
}

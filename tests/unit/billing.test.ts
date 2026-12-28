/**
 * The subscription lifecycle after checkout (#46): free, active, canceling,
 * past due and canceled, and what each Stripe webhook does to the local row.
 *
 * The rules live in app/Analytics/billing.ts as pure functions, so they are
 * tested directly. The database and Stripe calls are covered by source-level
 * checks on their shape, the same way entitlements.test.ts covers userIsPro().
 */
import type { SubscriptionLike } from '../../app/Analytics/billing'
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allowedActions, endsAtFor, statusFor, statusLine, summarizeRow, summarizeSubscription } from '../../app/Analytics/billing'

const ROOT = join(import.meta.dir, '../..')
const code = (p: string) => readFileSync(join(ROOT, p), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

// Fixed dates, never "today": 2027-01-01 and 2027-02-01 UTC.
const PERIOD_END = 1801440000
const CANCEL_AT = 1798761600
const iso = (s: number) => new Date(s * 1000).toISOString()

/** A Stripe subscription as the webhook receives it, period on the item (API 2025-03-31+). */
function sub(over: Partial<SubscriptionLike> = {}): SubscriptionLike {
  return {
    id: 'sub_123',
    status: 'active',
    cancel_at_period_end: false,
    cancel_at: null,
    items: { data: [{ current_period_end: PERIOD_END, price: { unit_amount: 1900, currency: 'usd', recurring: { interval: 'month' } } }] },
    ...over,
  }
}

describe('the five states', () => {
  test('a renewing subscription is active, with its renewal date and price', () => {
    expect(summarizeSubscription(sub())).toEqual({
      status: 'active',
      periodEnd: iso(PERIOD_END),
      endsAt: null,
      interval: 'month',
      amount: 1900,
      currency: 'usd',
    })
  })

  test('a cancel at period end is canceling, and ends when the paid period does', () => {
    const s = sub({ cancel_at_period_end: true })
    expect(statusFor(s)).toBe('canceling')
    expect(endsAtFor(s)).toBe(iso(PERIOD_END))
  })

  test('an explicit cancel_at is canceling too, and ends then', () => {
    expect(statusFor(sub({ cancel_at: CANCEL_AT }))).toBe('canceling')
    expect(endsAtFor(sub({ cancel_at: CANCEL_AT }))).toBe(iso(CANCEL_AT))
  })

  test('the older API shape, period on the subscription, reads the same', () => {
    const legacy = sub({ items: { data: [] }, current_period_end: PERIOD_END, cancel_at_period_end: true })
    expect(endsAtFor(legacy)).toBe(iso(PERIOD_END))
  })

  test('past due and canceled are their own states and have no end date to show', () => {
    expect(statusFor(sub({ status: 'past_due' }))).toBe('past_due')
    expect(statusFor(sub({ status: 'canceled', cancel_at_period_end: true }))).toBe('canceled')
    expect(endsAtFor(sub({ status: 'canceled', cancel_at_period_end: true }))).toBeNull()
    expect(statusFor(sub({ status: 'unpaid' }))).toBe('canceled')
    expect(statusFor(sub({ status: 'incomplete_expired' }))).toBe('canceled')
  })

  test('a checkout that never completed is still Free', () => {
    expect(statusFor(sub({ status: 'incomplete' }))).toBe('free')
  })

  test('trialing stays trialing until it is set to end', () => {
    expect(statusFor(sub({ status: 'trialing' }))).toBe('trialing')
    expect(statusFor(sub({ status: 'trialing', cancel_at_period_end: true }))).toBe('canceling')
  })
})

describe('the local row, when Stripe is not asked', () => {
  test('no row is Free', () => {
    expect(summarizeRow(null).status).toBe('free')
    expect(summarizeRow(undefined).status).toBe('free')
  })

  test('an active row is active until the webhook gives it an end date', () => {
    expect(summarizeRow({ provider_status: 'active', ends_at: null, unit_price: 1900 })).toMatchObject({ status: 'active', endsAt: null, amount: 1900 })
    expect(summarizeRow({ provider_status: 'active', ends_at: '2027-02-01T00:00:00.000Z' })).toMatchObject({ status: 'canceling', endsAt: '2027-02-01T00:00:00.000Z' })
  })

  test('canceled and past due rows say so', () => {
    expect(summarizeRow({ provider_status: 'canceled', ends_at: null }).status).toBe('canceled')
    expect(summarizeRow({ provider_status: 'past_due', ends_at: null }).status).toBe('past_due')
  })
})

describe('what each state may do', () => {
  test('free can do nothing here; checkout is the way in', () => {
    expect(allowedActions('free')).toEqual({ cancel: false, resume: false, portal: false })
  })

  test('active can cancel and open the portal, not resume', () => {
    expect(allowedActions('active')).toEqual({ cancel: true, resume: false, portal: true })
  })

  test('canceling can resume, not cancel twice', () => {
    expect(allowedActions('canceling')).toEqual({ cancel: false, resume: true, portal: true })
  })

  test('past due can still cancel, and needs the portal to fix the card', () => {
    expect(allowedActions('past_due')).toEqual({ cancel: true, resume: false, portal: true })
  })

  test('canceled keeps the portal for its invoices', () => {
    expect(allowedActions('canceled')).toEqual({ cancel: false, resume: false, portal: true })
  })
})

describe('the line under the plan', () => {
  test('names the date that matters in each state', () => {
    expect(statusLine(summarizeSubscription(sub()))).toBe('Renews on February 1, 2027.')
    expect(statusLine(summarizeSubscription(sub({ cancel_at_period_end: true })))).toContain('until February 1, 2027')
    expect(statusLine(summarizeSubscription(sub({ status: 'past_due' })))).toContain('Update the card')
    expect(statusLine(summarizeRow(null))).toBe('')
  })

  test('uses no em or en dashes', () => {
    for (const status of ['active', 'trialing', 'canceling', 'past_due', 'canceled'] as const) {
      const line = statusLine({ status, periodEnd: iso(PERIOD_END), endsAt: iso(PERIOD_END), interval: 'month', amount: 1900, currency: 'usd' })
      expect(line).not.toMatch(/[\u2013\u2014]/)
    }
  })
})

describe('webhook transitions', () => {
  const webhook = code('app/Actions/StripeWebhookAction.ts')

  test('created and updated both write the end date, so cancel and resume land in the row', () => {
    expect(webhook).toContain('const endsAt = endsAtFor(sub)')
    expect(webhook).toMatch(/ends_at = EXCLUDED\.ends_at/)
    expect(webhook).toMatch(/created: syncSubscription,\s*updated: syncSubscription/)
  })

  test('a cancel keeps provider_status active until the period ends, so Pro stays on', () => {
    // The status written is Stripe's own, and Stripe reports `active` for a
    // subscription set to cancel at period end. userIsPro() reads only the
    // status, so the paid period is honoured.
    expect(webhook).toMatch(/\[[^\]]*sub\.status[^\]]*endsAt\]/)
    expect(code('app/Analytics/entitlements.ts')).not.toContain('ends_at')
  })

  test('deleted marks the row canceled', () => {
    expect(webhook).toMatch(/deleted:[\s\S]*provider_status: 'canceled'/)
  })
})

describe('the billing endpoints', () => {
  const routes = code('routes/auth.ts')

  test('all four require a signed-in user', () => {
    for (const path of ['/api/billing\'', '/api/billing/cancel', '/api/billing/resume', '/api/billing/portal']) {
      const line = routes.split('\n').find(l => l.includes(path))
      expect(line).toBeDefined()
      expect(line).toContain('.middleware(\'auth\')')
    }
  })

  test('cancel is always at the end of the period, never immediate', () => {
    const cancel = code('app/Actions/Billing/CancelPlanAction.ts')
    expect(cancel).toContain('manageSubscription.cancelAtPeriodEnd(')
    expect(cancel).not.toMatch(/manageSubscription\.cancel\(|cancelSubscription\(/)
  })

  test('cancel and resume leave the local row to the webhook', () => {
    for (const file of ['CancelPlanAction', 'ResumePlanAction']) {
      const src = code(`app/Actions/Billing/${file}.ts`)
      expect(src).not.toMatch(/UPDATE subscriptions|updateTable\('subscriptions'\)/)
    }
  })

  test('the portal is declared to cancel at period end, matching the in-app cancel', () => {
    expect(code('config/saas.ts')).toMatch(/cancel: 'at_period_end'/)
  })
})

describe('the account page', () => {
  const account = code('resources/views/account.stx')

  test('Manage plan no longer sends a paying customer to the pricing page', () => {
    expect(account).not.toMatch(/to="\/pricing"[^>]*>Manage plan/)
    expect(account).toContain('href="#billing"')
  })

  test('it loads billing, and offers cancel, resume and the portal from what the API allows', () => {
    expect(account).toContain('/api/billing\'')
    expect(account).toContain('@click="cancelPlan"')
    expect(account).toContain('@click="resumePlan"')
    expect(account).toContain('@click="openPortal"')
  })
})

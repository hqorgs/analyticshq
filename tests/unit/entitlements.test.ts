/**
 * The first server-side plan check in this codebase, so these are the first
 * tests that a plan means anything at all.
 *
 * Two failure modes are worth more than the rest and are what most of this file
 * is about. One: a paying customer being told they are not. Two: two different
 * answers to "is this account paying" drifting apart, so the badge in the header
 * says Pro while the gate on the endpoint says otherwise — the exact divergence
 * a sibling app shipped.
 *
 * The database-backed resolution is not mocked, for the reason site-access.test.ts
 * gives. It is covered by source-level guarantees here about the SHAPE of the
 * queries, which is where both failure modes actually live.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  billingEnabled,
  DEFAULT_PLAN,
  featureUnavailableMessage,
  isUnlimited,
  limitReachedMessage,
  PAID_PLAN,
  PLAN_FEATURES,
  PLAN_LIMITS,
  SELF_HOSTED_FEATURES,
  SELF_HOSTED_LIMITS,
  SELF_HOSTED_PLAN,
} from '../../config/plans'

const ROOT = join(import.meta.dir, '../..')

/**
 * Source with comments removed.
 *
 * These files explain at length what they deliberately do NOT do — not consult
 * `ends_at`, not delegate to `manageSubscription.isValid()` — so a check for
 * their absence matches the explanation and fails on a correct file. Same false
 * positive no-third-party-assets.test.ts documents, and the same fix: match
 * code, not prose.
 */
const code = (p: string) => readFileSync(join(ROOT, p), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

const entitlements = code('app/Analytics/entitlements.ts')
const meAction = code('app/Actions/MeAction.ts')

describe('the plan catalogue', () => {
  test('free cannot add anyone, pro is unbounded', () => {
    // The product decision, in one place: unlimited teammates included in Pro at
    // no per-seat charge, and a hard paywall on Free.
    expect(PLAN_LIMITS[DEFAULT_PLAN]!.teammates).toBe(0)
    expect(isUnlimited(PLAN_LIMITS[PAID_PLAN]!.teammates)).toBe(true)
  })

  test('every declared plan has every limit', () => {
    // A missing key reads as `undefined`, and `count >= undefined` is false —
    // so a typo here would silently unlock rather than deny.
    for (const limits of [...Object.values(PLAN_LIMITS), SELF_HOSTED_LIMITS]) {
      for (const key of ['teammates', 'sites', 'retentionDays', 'monthlyEvents'] as const) {
        expect(typeof limits[key]).toBe('number')
        expect(Number.isNaN(limits[key])).toBe(false)
      }
    }
  })

  test('only enforced limits are declared', () => {
    // Each of these has an enforcement point (#50); listing one that nothing
    // reads would recreate what `plan` once was: scaffolding that reads as a
    // feature.
    for (const limits of Object.values(PLAN_LIMITS))
      expect(Object.keys(limits)).toEqual(['teammates', 'sites', 'retentionDays', 'monthlyEvents'])
  })

  test('free keeps 30 days and 10k events a month, as the pricing page says (#50)', () => {
    expect(PLAN_LIMITS[DEFAULT_PLAN]!.retentionDays).toBe(30)
    expect(PLAN_LIMITS[DEFAULT_PLAN]!.monthlyEvents).toBe(10_000)
    for (const limits of [PLAN_LIMITS[PAID_PLAN]!, SELF_HOSTED_LIMITS]) {
      expect(isUnlimited(limits.retentionDays)).toBe(true)
      expect(isUnlimited(limits.monthlyEvents)).toBe(true)
    }
  })

  test('free owns one site, as the pricing page says, and pro is unbounded (#50)', () => {
    expect(PLAN_LIMITS[DEFAULT_PLAN]!.sites).toBe(1)
    expect(isUnlimited(PLAN_LIMITS[PAID_PLAN]!.sites)).toBe(true)
    expect(isUnlimited(SELF_HOSTED_LIMITS.sites)).toBe(true)
  })

  test('self-hosted is unlimited', () => {
    expect(isUnlimited(SELF_HOSTED_LIMITS.teammates)).toBe(true)
    expect(SELF_HOSTED_PLAN).not.toBe(DEFAULT_PLAN)
  })

  test('a capability is a separate catalogue, not a widened limit', () => {
    // PlanLimits stays numeric. Mixing a boolean into it makes limits[resource]
    // a `number | boolean` and requirePlanAllows stops compiling in three places.
    for (const limits of Object.values(PLAN_LIMITS)) {
      for (const value of Object.values(limits))
        expect(typeof value).toBe('number')
    }
    for (const features of Object.values(PLAN_FEATURES))
      expect(Object.keys(features)).toEqual(['csvImport'])
  })

  test('the CSV importer is the paid plan and not the free one', () => {
    expect(PLAN_FEATURES[DEFAULT_PLAN]!.csvImport).toBe(false)
    expect(PLAN_FEATURES[PAID_PLAN]!.csvImport).toBe(true)
  })

  test('every plan declares every capability, as a real boolean', () => {
    // An omitted key reads as undefined at the gate. There is no Infinity to
    // inherit here, so absence has to be impossible rather than merely unlikely.
    for (const [name, features] of Object.entries(PLAN_FEATURES))
      expect({ name, csvImport: typeof features.csvImport }).toEqual({ name, csvImport: 'boolean' })
  })

  test('self-hosted declares its capabilities rather than inheriting them', () => {
    // Omitting the key here would paywall an install with nothing to buy and no
    // way to fix it from the UI.
    expect(SELF_HOSTED_FEATURES.csvImport).toBe(true)
    expect(Object.keys(SELF_HOSTED_FEATURES)).toEqual(['csvImport'])
  })

  test('the capability refusal names the capability, not teammates', () => {
    const msg = featureUnavailableMessage('Importing from a CSV file', 'bring your existing history into this site')
    expect(msg).toBe('Importing from a CSV file is a Pro feature. Upgrade to bring your existing history into this site.')
    expect(msg).not.toContain('add people to this site')
    expect(msg).not.toContain('—')
  })

  test('an undeclared capability fails closed', () => {
    // `=== true`, not truthiness: the boolean form of isUnlimited's reasoning.
    const entitlements = code('app/Analytics/entitlements.ts')
    expect(entitlements).toContain('features: PLAN_FEATURES[plan]!')
    expect(entitlements).toContain('features: SELF_HOSTED_FEATURES')
    expect(code('app/Analytics/http.ts')).toContain('if (features[feature] === true)')
  })

  test('isUnlimited is true only for a genuinely unbounded value', () => {
    expect(isUnlimited(Number.POSITIVE_INFINITY)).toBe(true)
    expect(isUnlimited(0)).toBe(false)
    expect(isUnlimited(100)).toBe(false)
    // NaN is not "unlimited"; it is a bug, and treating it as unlimited would
    // turn a bad limit into an open door.
    expect(isUnlimited(Number.NaN)).toBe(false)
  })
})

describe('billingEnabled', () => {
  const saved = process.env.STRIPE_SECRET_KEY

  test('is false with no Stripe key, which is the self-hosted signal', () => {
    delete process.env.STRIPE_SECRET_KEY
    try {
      expect(billingEnabled()).toBe(false)
    }
    finally {
      if (saved !== undefined)
        process.env.STRIPE_SECRET_KEY = saved
    }
  })

  test('is false for an empty key, not merely an absent one', () => {
    process.env.STRIPE_SECRET_KEY = ''
    try {
      expect(billingEnabled()).toBe(false)
    }
    finally {
      if (saved !== undefined)
        process.env.STRIPE_SECRET_KEY = saved
    }
  })

  test('is true once a key is set', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_anything'
    try {
      expect(billingEnabled()).toBe(true)
    }
    finally {
      if (saved !== undefined)
        process.env.STRIPE_SECRET_KEY = saved
    }
  })

  test('tests/setup.ts leaves billing on, so the gates are live in this suite', () => {
    // Worth asserting rather than discovering: a suite running with gating off
    // would never exercise the paywall, and a test that wants past a gate has to
    // make the site's owner Pro rather than assuming it is free.
    expect(billingEnabled()).toBe(true)
  })
})

describe('limitReachedMessage', () => {
  test('sells the upgrade on the free plan', () => {
    const msg = limitReachedMessage('teammates', 0, DEFAULT_PLAN)
    expect(msg).toMatch(/Pro/)
  })

  test('does not pretend there is a higher tier on the paid one', () => {
    // There is nothing above Pro to upgrade to, so it points at the two real
    // escape hatches instead of inventing one.
    const msg = limitReachedMessage('teammates', 100, PAID_PLAN)
    expect(msg).not.toMatch(/Upgrade to/)
    expect(msg).toMatch(/self-host|contact/i)
  })

  test('the site refusal talks about sites, not teammates', () => {
    const msg = limitReachedMessage('sites', 1, DEFAULT_PLAN)
    expect(msg).toBe('Free includes 1 site. Upgrade to Pro for unlimited sites.')
  })

  test('names the resource and the limit', () => {
    expect(limitReachedMessage('teammates', 100, PAID_PLAN)).toContain('100')
    expect(limitReachedMessage('teammates', 100, PAID_PLAN)).toContain('teammates')
  })
})

describe('how "is this account paying" is resolved', () => {
  test('the query asks for an active-or-trialing row directly', () => {
    // NOT "read the first row, then check its status". The webhook upserts by
    // provider_id, so a customer who cancels and resubscribes has two
    // type='default' rows — one canceled, one active — and an unordered LIMIT 1
    // can return the canceled one. They pay and stay un-upgraded. The framework's
    // manageSubscription.isValid() has exactly that shape, which is why this
    // does not delegate to it.
    expect(entitlements).toContain(`provider_status IN ('active', 'trialing')`)
    expect(entitlements).not.toContain('manageSubscription')
    expect(entitlements).not.toContain('hasActiveSubscription')
  })

  test('ends_at is deliberately not consulted', () => {
    // Stripe sets it when a subscription will stop at the end of a paid period
    // while provider_status stays active until it actually does. Treating a
    // future ends_at as unpaid would cut someone off from a period they bought.
    expect(entitlements).not.toContain('ends_at')
  })

  test('/api/me answers from the same function as the gates', () => {
    // Two definitions is how a billing page ends up saying Free while the
    // enforcement says Pro.
    expect(meAction).toContain('userIsPro')
    expect(meAction).not.toContain('hasActiveSubscription')
  })

  test('creating a site is gated on the account plan, and only creating (#50)', () => {
    const http = code('app/Analytics/http.ts')
    const handler = http.slice(http.indexOf("handlers.post('/api/sites',"), http.indexOf('function isValidTimeZone'))
    expect(handler).toContain('planForUser(Number(uid))')
    expect(handler).toContain('limits.sites')
    expect(handler).toContain('402')
    // Counted before the insert, so the refused site is never written.
    expect(handler.indexOf('limits.sites')).toBeLessThan(handler.indexOf("insertInto('sites')"))
    // planForSite and planForUser share one answer: the site asks for its owner's.
    expect(entitlements).toContain('return planForUser(ownerId)')
  })

  test('a site resolves its plan from its OWNER', () => {
    // An agency admin manages client sites they do not own; billing the caller
    // would mean a freelancer needs Pro to work on a client's paid site.
    expect(entitlements).toContain('siteOwnerId')
    expect(entitlements).toMatch(/SELECT owner_id FROM sites/)
  })

  test('self-hosted short-circuits before any query', () => {
    const fn = entitlements.slice(entitlements.indexOf('export async function planForSite'))
    const guard = fn.indexOf('billingEnabled()')
    const firstQuery = fn.indexOf('siteOwnerId(')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(firstQuery)
  })

  test('every incomplete path degrades to free, never to unlimited', () => {
    // A site mid-checkout, an ownerless shadow row created by /collect, or a
    // database hiccup must be free-tier — not broken, and not unlimited.
    const fn = entitlements.slice(entitlements.indexOf('export async function planForSite'))
    expect(fn).toContain('DEFAULT_PLAN')
    expect(fn).not.toContain('SELF_HOSTED_LIMITS\n')
    expect(entitlements).toContain('.catch(() => [])')
  })
})

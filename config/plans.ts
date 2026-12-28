/**
 * What each plan is allowed to do.
 *
 * Until now `plan` existed only as a word: the webhook wrote `'pro'` onto a
 * subscription row, `/api/me` reported it, and the dashboard swapped a badge.
 * Nothing anywhere was denied to anyone. This file is where a plan starts
 * meaning something, and it is deliberately the ONLY place that defines it —
 * every gate imports from here rather than re-deriving "are they paying",
 * because two copies of that question is how a billing page ends up saying
 * "Free" while the enforcement says "Pro".
 *
 * ## Only enforced limits live here
 *
 * Declaring a limit nothing reads is what `plan` already was: scaffolding that
 * reads as a feature. Add each one here when the code that enforces it lands,
 * not before. All three Free limits the pricing page advertises are now
 * enforced (hqorgs/analyticshq#50):
 *
 * - `sites`: POST /api/sites refuses the next site.
 * - `retentionDays`: every report window is clamped to it
 *   (app/Analytics/retention.ts), and the daily prune job deletes older rows
 *   once `FREE_RETENTION_PRUNE_FROM` below is set.
 * - `monthlyEvents`: counted when the dashboard loads, never on ingest
 *   (app/Analytics/usage.ts). Nothing is dropped or refused at the ceiling; the
 *   dashboard says so and offers the upgrade.
 */

/** Caps a plan imposes. One entry per limit that is actually enforced. */
export interface PlanLimits {
  /**
   * How many people the owner may grant access to, beyond themselves.
   * `Infinity` is the unlimited sentinel, so every `count >= limit` comparison
   * works without special-casing.
   */
  teammates: number
  /**
   * How many sites the account may own. Checked only when a site is created,
   * so an account already over the limit keeps every site it has and is
   * refused only the next one.
   */
  sites: number
  /**
   * Days of history the plan's reports reach back. Older rows are out of every
   * report window, and the prune job removes them once pruning has started.
   */
  retentionDays: number
  /**
   * Page views and custom events a month across every site the account owns.
   * A soft ceiling: ingest never checks it, so going over loses no data. It
   * drives the upgrade prompt.
   */
  monthlyEvents: number
}

export const PLAN_LIMITS: Record<string, PlanLimits> = {
  free: { teammates: 0, sites: 1, retentionDays: 30, monthlyEvents: 10_000 },
  pro: {
    teammates: Number.POSITIVE_INFINITY,
    sites: Number.POSITIVE_INFINITY,
    retentionDays: Number.POSITIVE_INFINITY,
    monthlyEvents: Number.POSITIVE_INFINITY,
  },
}

/**
 * The first day the prune job may delete a Free site's rows older than its
 * retention window, as YYYY-MM-DD in UTC, or null for not yet.
 *
 * Deleting is the one part of the Free limits that cannot be undone, and the
 * first run removes every Free site's history past 30 days at once. So it
 * starts on a date chosen on purpose, after Free accounts have been told,
 * rather than on whichever deploy first carries the code. Until then the job
 * logs what it would delete and deletes nothing. Reports already stop at the
 * window either way.
 */
export const FREE_RETENTION_PRUNE_FROM: string | null = null

/**
 * Capabilities a plan includes, as opposed to caps it imposes.
 *
 * Kept separate from `PlanLimits` rather than widened into it, because the two
 * are different questions with different failure modes. A limit is a number
 * compared against a count, with `Infinity` as its unlimited sentinel; a
 * capability is a boolean and has no sentinel at all. Putting one in the other
 * makes `limits[resource]` a `number | boolean`, and `requirePlanAllows` then
 * stops compiling in three places: `isUnlimited(limit)`, `count < limit`, and
 * the `limitReachedMessage(..., limit, ...)` call. Encoding the boolean as
 * 0/Infinity compiles but routes the refusal through `limitReachedMessage`,
 * whose free-plan branch below is hardcoded teammate copy, so the customer
 * would be told to upgrade "to add people to this site" when they tried to
 * import a CSV.
 *
 * Same rule as the limits above: only capabilities something actually enforces.
 */
export interface PlanFeatures {
  /** Uploading a CSV export from another analytics product to backfill history. */
  csvImport: boolean
}

export const PLAN_FEATURES: Record<string, PlanFeatures> = {
  free: { csvImport: false },
  pro: { csvImport: true },
}

/**
 * Declared, not inherited. A boolean has no `Infinity` to fall back on, so an
 * omitted key here reads as `undefined` at the gate and paywalls a self-hosted
 * install that has nothing to buy and no way to fix it from the UI.
 */
export const SELF_HOSTED_FEATURES: PlanFeatures = { csvImport: true }

/**
 * What to tell someone whose plan does not include a capability at all.
 *
 * No `plan` argument and no paid branch, unlike `limitReachedMessage`: the top
 * plan includes every capability, so a Pro branch here would be unreachable.
 */
export function featureUnavailableMessage(feature: string, action: string): string {
  return `${feature} is a Pro feature. Upgrade to ${action}.`
}

/** A user with no active subscription is on this. */
export const DEFAULT_PLAN = 'free'

/** The one paid plan, named once so checkout, webhook and gates cannot drift. */
export const PAID_PLAN = 'pro'

/**
 * Self-hosted installs leave Stripe unconfigured. They have nothing to upgrade
 * *to*, and the marketing site promises "self-hosting is free forever" — so the
 * whole tiering system goes inert rather than paywalling someone running their
 * own copy. See `billingEnabled()`.
 */
export const SELF_HOSTED_PLAN = 'self-hosted'
export const SELF_HOSTED_LIMITS: PlanLimits = {
  teammates: Number.POSITIVE_INFINITY,
  sites: Number.POSITIVE_INFINITY,
  retentionDays: Number.POSITIVE_INFINITY,
  monthlyEvents: Number.POSITIVE_INFINITY,
}

/**
 * Is this the hosted service that actually charges?
 *
 * A Stripe secret key is the single signal. Read from `process.env` rather than
 * the resolved config to stay free of import-order hazards — `config/env.ts`
 * declares the same variable with a `''` default, so the two agree.
 *
 * Note for tests: `tests/setup.ts` sets a fake `STRIPE_SECRET_KEY` so the
 * payments module can boot, which means billing is ENABLED across the suite and
 * plan gates are live. That is deliberate — a suite that runs with gating off
 * would never exercise the paywall — but it does mean a test that wants to get
 * past a gate has to make the site's owner Pro rather than assuming it is free.
 */
export function billingEnabled(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY)
}

/**
 * True for a limit that is not actually bounded.
 *
 * Compared against Infinity rather than written as `!Number.isFinite(value)`,
 * which is also true for NaN — so a limit that arrived malformed would read as
 * "unlimited" and open the gate. A bad limit has to fail closed. Callers pair
 * this with `count < limit`, which is false for NaN, so the two agree on denial.
 */
export function isUnlimited(value: number): boolean {
  return value === Number.POSITIVE_INFINITY
}

/**
 * What to tell someone who just hit a wall.
 *
 * On the top plan there is no higher tier to sell, so it says the honest thing
 * instead of "upgrade" — analyticshq is open source, and self-hosting is a real
 * answer we already advertise on the pricing page.
 */
export function limitReachedMessage(resource: string, limit: number, plan: string): string {
  if (plan === PAID_PLAN) {
    return `You have reached the Pro limit of ${limit} ${resource}. `
    + `analyticshq is open source, so self-host for unlimited ${resource} or contact us to raise it.`
  }
  if (resource === 'sites')
    return `Free includes ${limit} site. Upgrade to Pro for unlimited sites.`
  return `Inviting ${resource} is a Pro feature. Upgrade to add people to this site.`
}

/**
 * Handing a site to another person (hqorgs/analyticshq#48).
 *
 * The plan rule is pure and tested directly. The endpoints, the migration and
 * the dashboard are covered by checks on their source, as the rest of this
 * suite does, because the unit suite has no database.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateActionPayload } from '@stacksjs/router/action-validation'
import { planLosses, transferBlocker } from '../../app/Analytics/ownership'
import { DEFAULT_PLAN, PAID_PLAN, PLAN_FEATURES, PLAN_LIMITS, SELF_HOSTED_FEATURES, SELF_HOSTED_LIMITS, SELF_HOSTED_PLAN } from '../../config/plans'

const ROOT = join(import.meta.dir, '../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

const FREE = { plan: DEFAULT_PLAN, limits: PLAN_LIMITS[DEFAULT_PLAN]!, features: PLAN_FEATURES[DEFAULT_PLAN]! }
const PRO = { plan: PAID_PLAN, limits: PLAN_LIMITS[PAID_PLAN]!, features: PLAN_FEATURES[PAID_PLAN]! }
const SELF = { plan: SELF_HOSTED_PLAN, limits: SELF_HOSTED_LIMITS, features: SELF_HOSTED_FEATURES }

describe('the plan never drops in a handover', () => {
  test('pro to free loses limits', () => {
    expect(planLosses(PRO, FREE)).toEqual(expect.arrayContaining(['teammates', 'sites', 'retentionDays', 'monthlyEvents']))
  })

  test('same plan, or a larger one, loses nothing', () => {
    expect(planLosses(PRO, PRO)).toEqual([])
    expect(planLosses(FREE, PRO)).toEqual([])
    expect(planLosses(PRO, SELF)).toEqual([])
    expect(planLosses(SELF, SELF)).toEqual([])
  })

  test('a paid site cannot go to someone on Free', () => {
    const message = transferBlocker({ sitePlan: PRO, recipientPlan: FREE, recipientOwnedSites: 0, teammatesAfter: 1 })
    expect(message).toContain('on Pro through its current owner')
    expect(message).toContain('on Free')
    expect(message).not.toMatch(/[\u2013\u2014]/)
  })

  test('pro to pro is allowed', () => {
    expect(transferBlocker({ sitePlan: PRO, recipientPlan: PRO, recipientOwnedSites: 12, teammatesAfter: 30 })).toBeNull()
  })

  test('a self-hosted install never blocks', () => {
    expect(transferBlocker({ sitePlan: SELF, recipientPlan: SELF, recipientOwnedSites: 500, teammatesAfter: 500 })).toBeNull()
  })

  test('a free site still respects the recipient\'s own site count', () => {
    expect(transferBlocker({ sitePlan: FREE, recipientPlan: FREE, recipientOwnedSites: 1, teammatesAfter: 0 })).toContain('site')
    expect(transferBlocker({ sitePlan: FREE, recipientPlan: FREE, recipientOwnedSites: 0, teammatesAfter: 0 })).toBeNull()
  })

  test('a free site with teammates cannot land on a free owner', () => {
    expect(transferBlocker({ sitePlan: FREE, recipientPlan: FREE, recipientOwnedSites: 0, teammatesAfter: 1 })).not.toBeNull()
  })
})

describe('TransferRecipient', () => {
  const check = (data: Record<string, unknown>) => validateActionPayload(data, { user_id: 'TransferRecipient' } as never)

  test('accepts a positive whole id, as a number or digits', async () => {
    for (const value of [7, '7', ' 42 ']) {
      const result = await check({ user_id: value })
      expect(result.valid).toBe(true)
      expect(typeof result.validated.user_id).toBe('number')
    }
  })

  test('refuses anything else', async () => {
    for (const value of [0, -1, 1.5, 'abc', '', null, undefined, '7; DROP'])
      expect((await check({ user_id: value })).valid).toBe(false)
  })
})

describe('the endpoints', () => {
  const http = read('app/Analytics/http.ts')
  const routes = read('routes/analytics.ts')
  const handler = (key: string) => {
    const start = http.indexOf(`handlers.${key}`)
    return http.slice(start, http.indexOf('\n})', start))
  }

  test('all four are routed behind auth', () => {
    for (const [method, path] of [['get', '/transfer'], ['post', '/transfer'], ['delete', '/transfer'], ['post', '/transfer/accept']])
      expect(routes).toMatch(new RegExp(`route\\.${method}\\('/api/sites/\\{siteId\\}${path.replace('/', '\\/')}'.*\\.middleware\\('auth'\\)`))
  })

  test('only the owner can offer', () => {
    expect(handler(`post('/api/sites/{siteId}/transfer',`)).toContain('requireSiteOwner(request, siteId)')
    expect(handler(`post('/api/sites/{siteId}/transfer',`)).toContain(`{ user_id: 'TransferRecipient' }`)
  })

  test('only the owner or the recipient can cancel', () => {
    const body = handler(`delete('/api/sites/{siteId}/transfer',`)
    expect(body).toContain(`=== 'owner'`)
    expect(body).toContain('pending.toUserId !== uid')
  })

  test('removing or demoting the recipient withdraws the offer', () => {
    expect(handler(`delete('/api/sites/{siteId}/members/{userId}',`)).toContain('clearTransferTo(')
    expect(handler(`post('/api/sites/{siteId}/members',`)).toMatch(/if \(role !== 'admin'\)\s+await clearTransferTo/)
  })

  test('the owner still cannot be removed as a member', () => {
    expect(handler(`delete('/api/sites/{siteId}/members/{userId}',`)).toContain('The owner cannot be removed')
  })
})

describe('the handover itself', () => {
  const ownership = read('app/Analytics/ownership.ts')

  test('happens in one statement, guarded by the pending recipient', () => {
    const start = ownership.indexOf('export async function acceptTransfer')
    const accept = ownership.slice(start)
    expect(accept).toContain('WHERE id = $1 AND pending_owner_id = $2 AND owner_id IS NOT NULL')
    expect(accept).toContain('FOR UPDATE')
    expect(accept).toMatch(/INSERT INTO site_members[\s\S]*'admin'[\s\S]*ON CONFLICT \(site_id, user_id\) DO UPDATE SET role = 'admin'/)
    expect(accept).toContain('DELETE FROM site_members WHERE site_id = $1 AND user_id = $2')
    // One db call for the move, so there is no moment with two owners or none.
    expect(accept.match(/await run\(/g)).toHaveLength(1)
  })

  test('offers and accepts both run the plan check', () => {
    expect(ownership.match(/transferBlocker\(await factsFor\(/g)).toHaveLength(2)
  })
})

describe('migration 70', () => {
  const sql = read('database/migrations/0000000070-add-site-ownership-transfer.sql')
  const statements = sql.split('\n').filter(line => !line.startsWith('--')).join('\n')

  test('refuses to delete a user who still owns a site', () => {
    expect(statements).toContain('FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT NOT VALID')
  })

  test('drops an offer when its recipient is deleted', () => {
    expect(statements).toContain('FOREIGN KEY ("pending_owner_id") REFERENCES "users"("id") ON DELETE SET NULL')
  })

  test('follows the runner rules: no semicolon in a comment, nothing after the last statement', () => {
    for (const line of sql.split('\n').filter(l => l.startsWith('--')))
      expect(line).not.toContain(';')
    expect(sql.trimEnd().split('\n').at(-1)).toMatch(/^ALTER TABLE/)
  })
})

describe('the dashboard', () => {
  const dash = read('resources/views/dashboard.stx')

  test('shows the owner the control and the recipient the offer', () => {
    expect(dash).toContain(`@if (activeRole === 'owner')`)
    expect(dash).toContain('@if (handoverToMe)')
    expect(dash).toContain('Accept ownership')
  })

  test('a team change reloads the page instead of only scrolling to #site-settings', () => {
    const start = dash.indexOf('function reloadTeam()')
    const body = dash.slice(start, dash.indexOf('\n}', start))
    expect(body).not.toContain('route.hash')
    expect(body).toContain('reload: true')
  })
})

/**
 * Digests and alerts reach the whole team (hqorgs/analyticshq#47).
 *
 * Pure rules are tested directly. The jobs and the endpoint are covered by
 * checks on their source, because the unit suite has no database or mailer.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateActionPayload } from '@stacksjs/router/action-validation'
import { deliveryChannels } from '../../app/Alerts/delivery'
import { DEFAULT_PREFS, emailKey, mergeRecipients, teamRecipientsSql } from '../../app/Analytics/notify'

const ROOT = join(import.meta.dir, '../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

describe('recipients', () => {
  test('the alert\'s own addresses come first, then the team, each once', () => {
    expect(mergeRecipients(['oncall@agency.test', 'Owner@Site.test'], ['owner@site.test', 'viewer@site.test']))
      .toEqual(['oncall@agency.test', 'Owner@Site.test', 'viewer@site.test'])
  })

  test('anything that is not an address is dropped', () => {
    expect(mergeRecipients(['', 'nope'], ['  a@b.test  ', 'a@b.test'])).toEqual(['a@b.test'])
  })

  test('addresses compare without case or surrounding space', () => {
    expect(emailKey('  Ada@Example.TEST ')).toBe('ada@example.test')
  })

  test('both switches start on', () => {
    expect(DEFAULT_PREFS).toEqual({ digest: true, alerts: true })
  })
})

describe('the team query', () => {
  test('owner plus accepted members, minus anyone who switched this kind off', () => {
    for (const kind of ['digest', 'alerts'] as const) {
      const sql = teamRecipientsSql(kind)
      expect(sql).toContain('SELECT owner_id AS user_id FROM sites WHERE id = $1')
      expect(sql).toContain('SELECT user_id FROM site_members WHERE site_id = $1')
      expect(sql).toContain(`COALESCE(p.${kind}, true)`)
      // An invitation nobody has redeemed is not on the team yet.
      expect(sql).not.toContain('site_invites')
    }
  })

  test('refuses a kind it does not know, since the kind becomes a column name', () => {
    expect(() => teamRecipientsSql('digest; DROP TABLE users' as never)).toThrow()
  })
})

describe('alert delivery', () => {
  test('the team is added to the alert\'s email, never instead of it', () => {
    const channels = deliveryChannels(
      [{ type: 'email', to: 'oncall@agency.test' }, { type: 'slack', url: 'https://hooks.slack.test/x' }],
      ['owner@site.test', 'oncall@agency.test'],
    )
    expect(channels).toEqual([
      { type: 'email', to: 'oncall@agency.test' },
      { type: 'email', to: 'owner@site.test' },
      { type: 'slack', url: 'https://hooks.slack.test/x' },
    ])
  })

  test('an alert with only Slack still emails the team', () => {
    expect(deliveryChannels([{ type: 'webhook', url: 'https://example.test/hook' }], ['a@b.test']).map(c => c.type)).toEqual(['email', 'webhook'])
  })

  test('the alert job looks the team up and survives a failed lookup', () => {
    const job = read('app/Jobs/RunAnalyticsAlerts.ts')
    expect(job).toContain(`teamRecipients(alert.site_id, 'alerts')`)
    expect(job).toMatch(/\.catch\([\s\S]*?return \[\] as string\[\]/)
    expect(job).toContain('teamEmails,')
  })
})

describe('the digest', () => {
  const job = read('app/Jobs/SendAnalyticsDigest.ts')

  test('no longer goes to the owner alone', () => {
    expect(job).not.toContain('JOIN users u ON u.id = s.owner_id')
    expect(job).toContain(`teamRecipients(site.id, 'digest')`)
  })

  test('computes the summary once and sends each person their own copy', () => {
    expect(job.indexOf('siteSummary(site.id')).toBeLessThan(job.indexOf('for (const address of recipients)'))
    expect(job).toContain('to: address,')
  })

  test('both emails link to the reader\'s own switches', () => {
    for (const mail of ['app/Mail/AnalyticsDigest.ts', 'app/Mail/AnalyticsAlert.ts'])
      expect(read(mail)).toContain('&settings=open#notifications`')
    expect(read('resources/emails/analytics-digest.stx')).toContain('Turn it off for yourself')
  })
})

describe('your email switches', () => {
  const http = read('app/Analytics/http.ts')
  const routes = read('routes/analytics.ts')

  test('are routed behind auth', () => {
    expect(routes).toMatch(/route\.get\('\/api\/sites\/\{siteId\}\/notifications'.*\.middleware\('auth'\)/)
    expect(routes).toMatch(/route\.patch\('\/api\/sites\/\{siteId\}\/notifications'.*\.middleware\('auth'\)/)
  })

  test('change only the caller\'s own row, for anyone who can view the site', () => {
    const start = http.indexOf(`handlers.patch('/api/sites/{siteId}/notifications'`)
    const body = http.slice(start, http.indexOf('\n})', start))
    expect(body).toContain(`requireSiteRole(request, siteId, 'viewer')`)
    expect(body).toContain('setPreferences(String(siteId), Number(authUserId(request)), change)')
    expect(body).not.toContain('request.params.userId')
  })

  test('NotificationSwitch takes a boolean or nothing', async () => {
    const check = (data: Record<string, unknown>) => validateActionPayload(data, { digest: 'NotificationSwitch' } as never)
    expect((await check({ digest: false })).valid).toBe(true)
    expect((await check({ digest: true })).valid).toBe(true)
    expect((await check({})).valid).toBe(true)
    for (const value of ['false', 0, 1, 'yes'])
      expect((await check({ digest: value })).valid).toBe(false)
  })

  test('the dashboard shows them to every member', () => {
    const dash = read('resources/views/dashboard.stx')
    expect(dash).toContain('id="notifications"')
    expect(dash).toContain('Send me the digest')
    expect(dash).toContain('Send me alerts')
  })
})

describe('migration 71', () => {
  const sql = read('database/migrations/0000000071-create-site_notification_prefs-table.sql')

  test('defaults both switches on and cascades with its site and its person', () => {
    expect(sql).toContain('"digest" boolean NOT NULL DEFAULT true')
    expect(sql).toContain('"alerts" boolean NOT NULL DEFAULT true')
    expect(sql).toContain('REFERENCES "sites"("id") ON DELETE CASCADE')
    expect(sql).toContain('REFERENCES "users"("id") ON DELETE CASCADE')
  })

  test('follows the runner rules and is allowed by name', () => {
    for (const line of sql.split('\n').filter(l => l.startsWith('--')))
      expect(line).not.toContain(';')
    expect(sql.trimEnd().split('\n').at(-1)).toMatch(/^ALTER TABLE/)
    expect(read('config/code-style.ts')).toContain(`'0000000071-create-site_notification_prefs-table.sql'`)
  })
})

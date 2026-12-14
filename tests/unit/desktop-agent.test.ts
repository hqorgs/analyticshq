import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAnalyticsHqDesktopAgent } from '../../app/Desktop/Agent'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'analyticshq-desktop-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0)
    rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('AnalyticsHQ desktop agent', () => {
  it('saves site credentials with 0600 permissions and returns traffic summary + usage', async () => {
    const dir = tempDir()
    const agent = createAnalyticsHqDesktopAgent({
      dataDir: dir,
      env: {},
      stacksRegistryPath: join(dir, 'stacks-hq.json'),
      fetcher: (async (input: RequestInfo | URL) => {
        const u = String(input)
        if (u.endsWith('/api/v1/usage'))
          return new Response(JSON.stringify([{ meter: 'pageviews', used: 2450, limit: null, period: 'month', state: 'ok' }]), { status: 200 })
        if (u.includes('/api/v1/sites/site_123/summary')) {
          return new Response(JSON.stringify({
            site: { id: 'site_123', name: 'Stacks' },
            pageviews: 1200,
            visitors: 480,
            sessions: 590,
            bounceRate: 34.2,
            avgDurationSeconds: 165,
            realtimeVisitors: 3,
            topPages: [{ path: '/', pageviews: 600, visitors: 300 }],
            referrers: [{ source: 'github.com', pageviews: 250, visitors: 150 }],
            devices: [{ name: 'desktop', count: 900 }],
            browsers: [{ name: 'Chrome', count: 600 }],
            countries: [{ code: 'US', count: 500 }],
            timeseries: [{ bucket: '2026-12-03', pageviews: 500, visitors: 210 }, { bucket: '2026-12-04', pageviews: 700, visitors: 270 }],
            vitals: [{ metric: 'LCP', value: 1180, samples: 40 }],
          }), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      }) as typeof fetch,
    })

    const save = await agent.handle(new Request('http://127.0.0.1/__desktop/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://analyticshq.org', siteId: 'site_123', readKey: 'ahq_read_secret_987654321' }),
    }))
    expect(save?.status).toBe(200)
    expect(statSync(join(dir, 'profiles.json')).mode & 0o777).toBe(0o600)

    agent.applyDeepLink('analyticshq://vitals?range=30d')
    const intentResponse = await agent.handle(new Request('http://127.0.0.1/__desktop/intent'))
    expect(intentResponse).toBeDefined()
    const intentRes = await intentResponse!.json() as { intent: { tab: string, range: string } }
    expect(intentRes.intent).toEqual({ tab: 'vitals', range: '30d' })

    const overviewResponse = await agent.handle(new Request('http://127.0.0.1/__desktop/overview?range=7d'))
    expect(overviewResponse).toBeDefined()
    const overview = await overviewResponse!.json() as {
      connected: boolean
      summarySupported: boolean
      summary: { pageviews: number, realtimeVisitors: number }
      usage: Array<{ used: number }>
    }
    expect(overview.connected).toBe(true)
    expect(overview.summarySupported).toBe(true)
    expect(overview.summary.pageviews).toBe(1200)
    expect(overview.summary.realtimeVisitors).toBe(3)
    expect(overview.usage[0]?.used).toBe(2450)
  })
})

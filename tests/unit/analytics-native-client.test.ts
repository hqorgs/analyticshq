import { describe, expect, it } from 'bun:test'
import { fetchAnalyticsDashboard, formatCount, maskAnalyticsKey, normalizeAnalyticsHost, verifyAndSaveKey } from '../../resources/native/analytics-client'

describe('AnalyticsHQ native client', () => {
  it('normalizes hosts and masks keys', () => {
    expect(normalizeAnalyticsHost('analyticshq.org')).toBe('https://analyticshq.org')
    expect(maskAnalyticsKey('ahq_read_1234567890abcd')).toBe('ahq_read_1...abcd')
    expect(formatCount(12500)).toBe('12.5k')
  })

  it('verifies site key and fetches summary and usage', async () => {
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/v1/usage'))
        return Response.json({ meters: [{ label: 'Events', used: 5000, limit: 100000 }] })
      if (url.includes('/api/v1/sites/main/summary')) {
        return Response.json({
          pageviews: 4200,
          visitors: 1800,
          sessions: 2100,
          bounceRate: 38,
          avgDurationSeconds: 112,
          realtimeVisitors: 14,
          topPages: [{ path: '/', pageviews: 1500, visitors: 900 }],
          referrers: [{ source: 'github.com', pageviews: 600, visitors: 400 }],
          countries: [{ code: 'US', count: 800 }],
        })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const saved = await verifyAndSaveKey('https://analyticshq.org', 'main', 'ahq_read_secret1234', 'Main Site', fetcher)
    expect(saved.profile.siteId).toBe('main')
    const dash = await fetchAnalyticsDashboard(saved.profile, '7d', fetcher)
    expect(dash.summary.realtimeVisitors).toBe(14)
    expect(dash.summary.topPages[0]?.path).toBe('/')
  })
})

import { describe, expect, it } from 'bun:test'
import { abbreviateLocalPath, fetchAnalyticsDashboard, formatCount, maskAnalyticsKey, normalizeAnalyticsHost, rateVital, verifyAndSaveKey } from '../../resources/native/analytics-client'

describe('AnalyticsHQ native client', () => {
  it('normalizes hosts, abbreviates local paths, rates Core Web Vitals, and masks keys', () => {
    expect(normalizeAnalyticsHost('analyticshq.org')).toBe('https://analyticshq.org')
    expect(maskAnalyticsKey('ahq_read_1234567890abcd')).toBe('ahq_read_1...abcd')
    expect(formatCount(12500)).toBe('12.5k')
    expect(abbreviateLocalPath('/Users/chris/Code/stacks')).toBe('~/Code/stacks')
    expect(rateVital('CLS', 0.04)).toBe('good')
    expect(rateVital('LCP', 3100)).toBe('needs-improvement')
    expect(rateVital('TTFB', 2100)).toBe('poor')
    expect(rateVital('INP', 120)).toBe('good')
  })

  it('verifies site key and maps summary devices, browsers, vitals, and usage', async () => {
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
          devices: [{ name: 'desktop', count: 3100 }, { name: 'mobile', count: 1100 }],
          browsers: [{ name: 'Chrome', count: 2400 }, { name: 'Safari', count: 1200 }],
          operatingSystems: [{ name: 'macOS', count: 2200 }],
          vitals: [
            { metric: 'CLS', value: 0.017, samples: 40 },
            { metric: 'FCP', value: 2100, samples: 40 },
            { metric: 'LCP', value: 4500, samples: 40 },
          ],
        })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const saved = await verifyAndSaveKey('https://analyticshq.org', 'main', 'ahq_read_secret1234', 'Main Site', fetcher)
    expect(saved.profile.siteId).toBe('main')
    const dash = await fetchAnalyticsDashboard(saved.profile, '7d', fetcher)
    expect(dash.summary.realtimeVisitors).toBe(14)
    expect(dash.summary.topPages[0]?.path).toBe('/')
    expect(dash.summary.devices[0]?.device).toBe('Desktop')
    expect(dash.summary.devices[1]?.device).toBe('Mobile')
    expect(dash.summary.browsers[0]?.browser).toBe('Chrome')
    expect(dash.summary.operatingSystems[0]?.os).toBe('macOS')
    expect(dash.summary.vitals[0]?.rating).toBe('good')
    expect(dash.summary.vitals[1]?.rating).toBe('needs-improvement')
    expect(dash.summary.vitals[2]?.rating).toBe('poor')
  })
})

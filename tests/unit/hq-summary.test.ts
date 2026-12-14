import { describe, expect, it } from 'bun:test'
import { handleSiteSummaryRequest, resolveRange } from '../../app/Hq/summary'

describe('GET /api/v1/sites/{siteId}/summary', () => {
  it('returns 404 when key is missing, invalid, or belongs to a different site', async () => {
    const deps = {
      findByReadKey: async (key: string) => key === 'good_key' ? { id: 'site_a', name: 'Stacks', ownerId: 9 } : null,
      loadSummary: async () => { throw new Error('should not load') },
    }

    const noKey = await handleSiteSummaryRequest({ url: 'https://analyticshq.org/api/v1/sites/site_a/summary', headers: new Headers() }, 'site_a', deps)
    expect(noKey.status).toBe(404)

    const wrongSite = await handleSiteSummaryRequest({
      url: 'https://analyticshq.org/api/v1/sites/site_b/summary',
      headers: new Headers({ authorization: 'Bearer good_key' }),
    }, 'site_b', deps)
    expect(wrongSite.status).toBe(404)
  })

  it('returns the site summary for the matching read key and time range', async () => {
    let seenFrom = ''
    let seenTo = ''
    const res = await handleSiteSummaryRequest(
      {
        url: 'https://analyticshq.org/api/v1/sites/site_a/summary?from=2026-12-01T00:00:00.000Z&to=2026-12-04T00:00:00.000Z',
        headers: new Headers({ authorization: 'Bearer good_key' }),
      },
      'site_a',
      {
        findByReadKey: async () => ({ id: 'site_a', name: 'Stacks', ownerId: 9 }),
        loadSummary: async (site, from, to) => {
          seenFrom = from.toISOString()
          seenTo = to.toISOString()
          return {
            site: { id: site.id, name: site.name },
            range: { from: seenFrom, to: seenTo, granularity: 'day' },
            pageviews: 1240,
            visitors: 510,
            sessions: 620,
            bounceRate: 38.4,
            avgDurationSeconds: 142,
            realtimeVisitors: 4,
            topPages: [{ path: '/docs', pageviews: 420, visitors: 210 }],
            referrers: [{ source: 'github.com', pageviews: 300, visitors: 160 }],
            devices: [{ name: 'desktop', count: 1000 }],
            browsers: [{ name: 'Chrome', count: 700 }],
            countries: [{ code: 'US', count: 620 }],
            timeseries: [{ bucket: '2026-12-04', pageviews: 410, visitors: 190 }],
            vitals: [{ metric: 'LCP', value: 1120, samples: 88 }],
          }
        },
      },
    )

    expect(res.status).toBe(200)
    expect(seenFrom).toBe('2026-12-01T00:00:00.000Z')
    expect(seenTo).toBe('2026-12-04T00:00:00.000Z')
    const body = await res.json() as { pageviews: number, topPages: Array<{ path: string }> }
    expect(body.pageviews).toBe(1240)
    expect(body.topPages[0]?.path).toBe('/docs')
  })

  it('defaults to 7 days and clamps excessive ranges', () => {
    const now = new Date('2026-12-04T12:00:00.000Z')
    const def = resolveRange('https://analyticshq.org/api/v1/sites/s/summary', now)
    expect(Math.round((def.to.getTime() - def.from.getTime()) / 86_400_000)).toBe(7)

    const clamped = resolveRange('https://analyticshq.org/api/v1/sites/s/summary?from=2020-01-01T00:00:00.000Z&to=2026-12-04T00:00:00.000Z', now)
    expect(Math.round((clamped.to.getTime() - clamped.from.getTime()) / 86_400_000)).toBe(366)
  })
})

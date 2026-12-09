/**
 * The health endpoint analyticshq exposes, registered via native `route.health()`.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createStacksRouter } from '@stacksjs/router'

const ROOT = join(import.meta.dir, '../..')

describe('native route.health() for analyticshq', () => {
  it('registers /api/health, /api/health/live, and /api/health/ready via route.health()', () => {
    const analyticsRoutes = readFileSync(join(ROOT, 'routes/analytics.ts'), 'utf8')
    expect(analyticsRoutes).toContain('route.health({')
    expect(analyticsRoutes).toContain('app: \'analyticshq\'')
    expect(analyticsRoutes).toContain('geoCity: geoHasCities()')
  })

  it('answers with app identity, no-store cache headers, and geo extra facts', async () => {
    const router = createStacksRouter()
    router.health({ app: 'analyticshq', extra: () => ({ geo: false, geoRegion: false, geoCity: false }) })

    const liveRes = await router.handleRequest(new Request('http://localhost/api/health/live'))
    expect(liveRes.status).toBe(200)
    expect(liveRes.headers.get('cache-control')).toBe('no-store')
    expect((await liveRes.json() as { app?: string }).app).toBe('analyticshq')

    const healthRes = await router.handleRequest(new Request('http://localhost/api/health'))
    expect([200, 503]).toContain(healthRes.status)
    expect(healthRes.headers.get('cache-control')).toBe('no-store')
    const body = await healthRes.json() as { app?: string, geo?: boolean, geoRegion?: boolean, geoCity?: boolean }
    expect(body.app).toBe('analyticshq')
    expect(body.geo).toBe(false)
    expect(body.geoRegion).toBe(false)
    expect(body.geoCity).toBe(false)
  })
})

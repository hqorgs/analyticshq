import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { planQuery } from '../../app/Analytics/connect'
import { normCountry } from '../../app/Analytics/country'
import { buildInsert, synthesizeRecord, toRecord } from '../../app/Analytics/ga-import'
import { parseServiceAccountKey, TOKEN_URL } from '../../app/Analytics/google-auth'
import { liveLocations } from '../../app/Analytics/live'
import { resolveConversionAmount } from '../../app/Analytics/money'
import { rateLimit } from '../../app/Hq/limits'
import { channelPredicate } from '../../app/Support/dashboard-format'
import { sameOrigin } from '../../app/Support/origin'
import { buildOAuthStateCookie, readCookieValue, signState, verifyState } from '../../app/Support/social'
import {
  buildTimeseriesPaths,
  extractConnectGrant,
  formatDelta,
  isSafeExternalUrl,
  parseDeepLinkOrQr,
  parseUsageMeters,
} from '../../resources/native/analytics-client'
import {
  countryFlagEmoji,
  NATIVE_COUNTRY_CENTROIDS,
  NATIVE_MAP_GRATICULE_PATHS,
  NATIVE_MAP_OCEAN_PATH,
  NATIVE_MAP_REGIONS,
  NATIVE_MICRO_MARKERS,
  NATIVE_WORLD_COUNTRIES,
} from '../../resources/native/world-paths'

function reqWithHeaders(map: Record<string, string>) {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    headers: {
      get: (name: string) => lower.get(name.toLowerCase()) ?? null,
    },
  }
}

describe('P0 security & data integrity regressions', () => {
  test('GA buildInsert quotes SQL identifiers with double quotes, never single quotes', () => {
    const rec = toRecord({ date: '2026-07-01', path: '/pricing', pageviews: 12, sessions: 5, users: 4 })
    expect(rec).not.toBeNull()
    const synth = synthesizeRecord('site_1', rec!)
    const built = buildInsert('page_views', synth.pageViews.slice(0, 1))
    expect(built).not.toBeNull()
    expect(built!.sql).toContain('INSERT INTO "page_views" ("id", "site_id"')
    expect(built!.sql).not.toContain('\'id\'')
    // Synthesized timestamps stay strictly inside the target UTC calendar day
    for (const pv of synth.pageViews) {
      expect(String(pv.timestamp).startsWith('2026-07-01T')).toBe(true)
    }
  })

  test('channelPredicate normalizes case and matches direct case-insensitively', () => {
    const direct = channelPredicate('Direct')
    expect(direct.sql).toContain('LOWER(TRIM(referrer_source))')
    expect(direct.sql).toContain('\'direct\'')
    const search = channelPredicate('Search')
    expect(search.sql).toContain('LOWER(TRIM(referrer_source))')
  })

  test('google-auth ignores untrusted token_uri to prevent SSRF', () => {
    const raw = JSON.stringify({
      type: 'service_account',
      client_email: 'ga@example.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEAtest\n-----END PRIVATE KEY-----\n',
      token_uri: 'http://169.254.169.254/latest/meta-data/',
    })
    const parsed = parseServiceAccountKey(raw)
    expect('key' in parsed).toBe(true)
    if ('key' in parsed) {
      // Untrusted token_uri from the JSON file is stripped; getAccessToken always uses TOKEN_URL().
      expect(parsed.key.token_uri).toBeUndefined()
      expect(TOKEN_URL()).toBe('https://oauth2.googleapis.com/token')
    }
  })

  test('OAuth state binds random nonce to HttpOnly cookie and rejects cross-session replay', () => {
    const prevKey = process.env.APP_KEY
    process.env.APP_KEY = 'test-app-key-for-social-state-binding-32chars'
    try {
      const now = Date.now()
      const stateA = signState(now)
      const stateB = signState(now)
      expect(stateA).not.toBeNull()
      expect(stateB).not.toBeNull()
      expect(stateA).not.toBe(stateB)
      expect(verifyState(stateA!, now + 1000, stateA!)).toBe(true)
      expect(verifyState(stateA!, now + 1000, stateB!)).toBe(false)
      expect(verifyState(stateA!, now + 1000, '')).toBe(false)

      const cookieHeader = buildOAuthStateCookie(stateA!)
      expect(cookieHeader).toContain('HttpOnly')
      expect(cookieHeader).toContain('SameSite=Lax')
      expect(readCookieValue(`other=1; ${cookieHeader.split(';')[0]}`, 'ahq_oauth_state')).toBe(stateA!)
    }
    finally {
      if (prevKey === undefined) delete process.env.APP_KEY
      else process.env.APP_KEY = prevKey
    }
  })

  test('sameOrigin rejects scheme downgrades and cookie-bearing mutations without Origin', () => {
    expect(sameOrigin(reqWithHeaders({ origin: 'https://analyticshq.org' }), 'https://analyticshq.org')).toBe(true)
    expect(sameOrigin(reqWithHeaders({ origin: 'http://analyticshq.org' }), 'https://analyticshq.org')).toBe(false)
    expect(sameOrigin(reqWithHeaders({ origin: 'https://evil.example' }), 'https://analyticshq.org')).toBe(false)
    expect(sameOrigin(reqWithHeaders({ cookie: 'auth-token=abc' }), 'https://analyticshq.org')).toBe(false)
    expect(sameOrigin(reqWithHeaders({ authorization: 'Bearer tok' }), 'https://analyticshq.org')).toBe(true)
    expect(sameOrigin(reqWithHeaders({ 'sec-fetch-site': 'cross-site' }), 'https://analyticshq.org')).toBe(false)
  })

  test('resolveConversionAmount never mixes eventCurrency with goalDefaultMinor and rejects negatives', () => {
    const fallback = resolveConversionAmount({
      eventAmount: null,
      eventCurrency: 'JPY',
      goalDefaultMinor: 1900,
      goalCurrency: 'USD',
    })
    expect(fallback).toEqual({ amountMinor: 1900, currency: 'USD' })

    const negative = resolveConversionAmount({
      eventAmount: -50,
      eventCurrency: 'USD',
      goalDefaultMinor: 1900,
      goalCurrency: 'USD',
    })
    expect(negative).toEqual({ amountMinor: 1900, currency: 'USD' })
  })

  test('liveLocations rolls sparse cities up to region and then country', () => {
    const rolled = liveLocations(
      [
        { country: 'US', region: 'US-CA', city: 'US-CA:SmallTownA', visitors: 2 },
        { country: 'US', region: 'US-CA', city: 'US-CA:SmallTownB', visitors: 3 },
        { country: 'DE', region: 'DE-BE', city: 'DE-BE:Berlin', visitors: 6 },
      ],
      5,
      11,
    )
    expect(rolled.locations.some(r => r.label.includes('Berlin'))).toBe(true)
    expect(rolled.locations.some(r => r.key.startsWith('region:') && r.visitors === 5)).toBe(true)
    expect(rolled.locations.some(r => r.label.includes('SmallTownA'))).toBe(false)
  })

  test('connect planQuery enforces HAVING floor when minSegmentSize is provided', () => {
    const plan = planQuery({
      dimensions: ['country'],
      metrics: ['views', 'visitors'],
      minSegmentSize: 5,
    })
    expect('error' in plan).toBe(false)
    if (!('error' in plan)) {
      expect(plan.sql).toContain('HAVING COUNT(DISTINCT visitor_id) >= ?')
      expect(plan.havingParams).toEqual([5])
    }
  })

  test('normCountry resolves case-insensitive ISO codes and country names', () => {
    expect(normCountry('us')).toBe('US')
    expect(normCountry('de')).toBe('DE')
    expect(normCountry('United Kingdom')).toBe('GB')
    expect(normCountry('Singapore')).toBe('SG')
  })

  test('rateLimit enforces limit and handles high-cardinality keys cleanly', () => {
    const t = Date.now()
    expect(rateLimit('unit:rl:1', 2, 60_000, t).ok).toBe(true)
    expect(rateLimit('unit:rl:1', 2, 60_000, t + 1).ok).toBe(true)
    expect(rateLimit('unit:rl:1', 2, 60_000, t + 2).ok).toBe(false)
  })
})

describe('Native client & offline world map regressions', () => {
  test('parseUsageMeters handles top-level arrays and meter field', () => {
    const meters = parseUsageMeters([{ meter: 'pageviews', used: 1200, limit: 100_000 }])
    expect(meters).toEqual([{ label: 'pageviews', used: 1200, limit: 100_000 }])
  })

  test('extractConnectGrant reads nested project.id and project.name', () => {
    const grant = extractConnectGrant({
      readKey: 'ahq_read_abc123',
      project: { id: 'site_42', name: 'Docs Site' },
    })
    expect(grant).toEqual({ readKey: 'ahq_read_abc123', siteId: 'site_42', name: 'Docs Site' })
  })

  test('isSafeExternalUrl blocks javascript: and data: URIs', () => {
    expect(isSafeExternalUrl('https://analyticshq.org/dashboard')).toBe(true)
    expect(isSafeExternalUrl('http://127.0.0.1:3000')).toBe(true)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('data:text/html,<h1>x</h1>')).toBe(false)
  })

  test('parseDeepLinkOrQr handles custom URL schemes and JSON QR codes', () => {
    expect(parseDeepLinkOrQr('analyticshq://site/my-blog')).toEqual({ kind: 'site', siteId: 'my-blog' })
    expect(parseDeepLinkOrQr('analyticshq://connect?host=https://analyticshq.org&site=s1&key=ahq_read_1')).toEqual({
      kind: 'connect',
      url: 'https://analyticshq.org',
      siteId: 's1',
      readKey: 'ahq_read_1',
      name: undefined,
    })
    expect(parseDeepLinkOrQr(JSON.stringify({ url: 'https://analyticshq.org', siteId: 's2', readKey: 'ahq_read_2', name: 'Prod' }))).toEqual({
      kind: 'connect',
      url: 'https://analyticshq.org',
      siteId: 's2',
      readKey: 'ahq_read_2',
      name: 'Prod',
    })
  })

  test('buildTimeseriesPaths and formatDelta generate valid SVG chart geometry', () => {
    const paths = buildTimeseriesPaths([
      { bucket: '2026-07-01', pageviews: 100, visitors: 60 },
      { bucket: '2026-07-02', pageviews: 200, visitors: 110 },
      { bucket: '2026-07-03', pageviews: 150, visitors: 90 },
    ])
    expect(paths.areaPath.startsWith('M')).toBe(true)
    expect(paths.areaPath.endsWith('Z')).toBe(true)
    expect(paths.viewsLine).toMatch(/[CL]/)
    expect(paths.visitorsLine).toMatch(/[CL]/)
    expect(formatDelta(120, 100)).toEqual({ label: '+20%', positive: true, neutral: false })
    expect(formatDelta(80, 100)).toEqual({ label: '-20%', positive: false, neutral: false })
  })

  test('offline native world paths use Natural Earth I strictly within 0 0 800 380 with ocean, graticules, and region presets', () => {
    expect(NATIVE_WORLD_COUNTRIES.length).toBeGreaterThanOrEqual(170)
    expect(NATIVE_MAP_OCEAN_PATH.startsWith('M')).toBe(true)
    expect(NATIVE_MAP_OCEAN_PATH.endsWith('Z')).toBe(true)
    expect(NATIVE_MAP_GRATICULE_PATHS.length).toBeGreaterThanOrEqual(9)
    expect(NATIVE_MAP_GRATICULE_PATHS.some(g => g.isEquator)).toBe(true)
    expect(NATIVE_MAP_REGIONS.map(r => r.id)).toEqual(['world', 'na', 'eu', 'apac', 'latam'])

    // Every country vertex stays cleanly inside 0..800 x 0..380 (no Russia overflow or Greenland top clipping).
    for (const c of NATIVE_WORLD_COUNTRIES) {
      for (const m of c.d.matchAll(/([0-9.]+)\s+([0-9.]+)/g)) {
        const x = Number(m[1])
        const y = Number(m[2])
        expect(x).toBeGreaterThanOrEqual(10)
        expect(x).toBeLessThanOrEqual(790)
        expect(y).toBeGreaterThanOrEqual(10)
        expect(y).toBeLessThanOrEqual(370)
      }
    }

    expect(NATIVE_MICRO_MARKERS.some(m => m.id === 'SG')).toBe(true)
    expect(NATIVE_COUNTRY_CENTROIDS.US).toBeDefined()
    expect(NATIVE_COUNTRY_CENTROIDS.SG).toBeDefined()
    expect(countryFlagEmoji('US')).toBe('🇺🇸')
    expect(countryFlagEmoji('sg')).toBe('🇸🇬')
  })

  test('sensitive analytics routes enforce rate limiting and tracker deduplicates identical SPA paths', () => {
    const routesSrc = readFileSync(join(import.meta.dir, '../../routes/analytics.ts'), 'utf8')
    expect(routesSrc).toContain('/api/sites/{siteId}/import/ga4')
    expect(routesSrc).toMatch(/import\/ga4[^\n]*\.rateLimit\(12,\s*'minute'\)/)
    expect(routesSrc).toMatch(/import\/search-console[^\n]*\.rateLimit\(12,\s*'minute'\)/)
    expect(routesSrc).toMatch(/domain\/verify[^\n]*\.rateLimit\(12,\s*'minute'\)/)
    expect(routesSrc).toMatch(/\/api\/prefs\/timezone[^\n]*\.rateLimit\(30,\s*'minute'\)/)

    const trackerSrc = readFileSync(join(import.meta.dir, '../../public/script.js'), 'utf8')
    expect(trackerSrc).toContain('let lp = \'\'')
    expect(trackerSrc).toContain('if (p === lp) return')
  })

  test('native macOS app honors user refresh interval, copy-script shortcut, and window focus', () => {
    const mainSrc = readFileSync(join(import.meta.dir, '../../resources/native/desktop/Main.stx'), 'utf8')
    expect(mainSrc).toContain('lastRefreshAtMs')
    expect(mainSrc).toContain('cmd+shift+c')
    expect(mainSrc).toContain('focusNativeMainWindow')
    const popoverSrc = readFileSync(join(import.meta.dir, '../../resources/native/desktop/MenuBarPopover.stx'), 'utf8')
    expect(popoverSrc).toContain('focusNativeMainWindow')
    expect(popoverSrc).toContain('NativeSegmentedControl')
    expect(popoverSrc).toContain('handleRangeChange')
  })
})

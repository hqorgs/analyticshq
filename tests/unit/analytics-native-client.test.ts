import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import {
  abbreviateLocalPath,
  browserSymbol,
  buildCustomWindowPreset,
  buildLiveSparkline,
  buildMarkdownReport,
  buildPairingDeepLink,
  buildPortfolioMarkdownReport,
  buildShareSummaryText,
  buildTimeseriesChart,
  buildVitalsMarkdownReport,
  computeMapViewport,
  deviceSymbol,
  emptyAnalyticsSummary,
  extractReferrerDomain,
  fetchAnalyticsDashboard,
  fetchPortfolioSummaries,
  formatCityLabel,
  formatCount,
  formatCountWithUnit,
  formatCurrencyMinor,
  formatDelta,
  formatPagesPerSession,
  formatQuotaLabel,
  formatRegionLabel,
  friendlyCountryName,
  groupCountriesByRegion,
  maskAnalyticsKey,
  nearestBucketIndex,
  normalizeAnalyticsHost,
  osSymbol,
  parseCustomDateWindow,
  parseDeepLinkOrQr,
  pluralize,
  rateVital,
  referrerBrandColor,
  referrerFaviconUrl,
  referrerInitial,
  siteIdentityColor,
  verifyAndSaveKey,
  vitalMeta,
  vitalOptimizationTip,
} from '../../resources/native/analytics-client'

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

  it('pluralizes counts accurately across singular, zero, and plural labels', () => {
    expect(pluralize(1, 'pageview')).toBe('pageview')
    expect(pluralize(0, 'pageview')).toBe('pageviews')
    expect(pluralize(2, 'pageview')).toBe('pageviews')
    expect(formatCountWithUnit(1, 'pageview')).toBe('1 pageview')
    expect(formatCountWithUnit(1, 'session')).toBe('1 session')
    expect(formatCountWithUnit(1, 'country', 'countries')).toBe('1 country')
    expect(formatCountWithUnit(3, 'country', 'countries')).toBe('3 countries')
    expect(formatCountWithUnit(1, 'active path')).toBe('1 active path')
    expect(formatCountWithUnit(1250, 'visitor')).toBe('1.3k visitors')
    expect(friendlyCountryName('US', 'United States of America')).toBe('United States')
    expect(deviceSymbol('Mobile')).toBe('iphone')
    expect(deviceSymbol('Desktop')).toBe('desktopcomputer')
    expect(siteIdentityColor('site-a')).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('builds labeled interactive timeseries charts and finds nearest hovered bucket', () => {
    const series = [
      { bucket: '2026-12-19T00', pageviews: 0, visitors: 0 },
      { bucket: '2026-12-19T06', pageviews: 1, visitors: 1 },
      { bucket: '2026-12-19T12', pageviews: 0, visitors: 0 },
      { bucket: '2026-12-19T18', pageviews: 1, visitors: 1 },
    ]
    const chart = buildTimeseriesChart(series, '24h', 880, 210)
    expect(chart.maxValue).toBe(2)
    expect(chart.yTicks.map(t => t.value)).toEqual([0, 1, 2])
    expect(chart.xTicks.length).toBeGreaterThanOrEqual(4)
    expect(chart.points).toHaveLength(4)
    expect(chart.peakPoint?.index).toBe(1)
    expect(chart.viewsLine.startsWith('M')).toBe(true)
    expect(chart.areaPath.endsWith('Z')).toBe(true)
    expect(chart.visitorsAreaPath.endsWith('Z')).toBe(true)
    expect(chart.totalPageviews).toBe(2)
    expect(chart.avgPageviews).toBe(0.5)
    expect(chart.points[1]?.sharePct).toBe(50)
    expect(nearestBucketIndex(chart.points, chart.points[2].x)).toBe(2)

    const prev = [
      { bucket: '2026-12-18T00', pageviews: 0, visitors: 0 },
      { bucket: '2026-12-18T06', pageviews: 2, visitors: 2 },
      { bucket: '2026-12-18T12', pageviews: 0, visitors: 0 },
      { bucket: '2026-12-18T18', pageviews: 1, visitors: 1 },
    ]
    const compared = buildTimeseriesChart(series, '24h', 880, 210, undefined, prev)
    expect(compared.hasPreviousSeries).toBe(true)
    expect(compared.previousLine.startsWith('M')).toBe(true)
    expect(compared.points[1]?.prevPageviews).toBe(2)
    expect(compared.points[1]?.prevDeltaLabel).toBe('-50%')
    expect(formatDelta(40, 50, true)).toEqual({ label: '-20%', positive: true, neutral: false })
    expect(formatDelta(60, 50, true)).toEqual({ label: '+20%', positive: false, neutral: false })
    expect(formatRegionLabel('US-CA').name).toBe('CA, US')
    expect(formatCityLabel('US-CA:San Diego').name).toBe('San Diego, CA')
    expect(formatCurrencyMinor(1250)).toBe('$12.50')
  })

  it('builds Core Web Vitals metadata, browser/OS symbols, pairing links, and share summaries', () => {
    const lcp = vitalMeta('LCP', 2200)
    expect(lcp.fullName).toBe('Largest Contentful Paint')
    expect(lcp.goodLabel).toBe('<= 2.5s')
    expect(lcp.markerPct).toBeGreaterThan(0)
    expect(lcp.markerPct).toBeLessThan(lcp.goodZonePct)
    expect(browserSymbol('Safari')).toBe('safari.fill')
    expect(osSymbol('macOS')).toBe('laptopcomputer')
    expect(formatQuotaLabel('pageviews')).toBe('Pageviews')

    const profile = {
      id: 'test-site',
      name: 'Soulence Law',
      url: 'https://analyticshq.org',
      siteId: 'soulence',
      readKey: 'ahq_read_abc123456',
      createdAt: '2026-12-20T00:00:00.000Z',
    }
    const link = buildPairingDeepLink(profile)
    const parsed = parseDeepLinkOrQr(link)
    expect(parsed?.kind).toBe('connect')
    if (parsed?.kind === 'connect') {
      expect(parsed.siteId).toBe('soulence')
      expect(parsed.readKey).toBe('ahq_read_abc123456')
      expect(parsed.name).toBe('Soulence Law')
    }
    const shareText = buildShareSummaryText(profile, '24h', {
      ...emptyAnalyticsSummary(),
      pageviews: 1,
      visitors: 1,
      sessions: 1,
    })
    expect(shareText).toContain('1 pageview · 1 visitor · 1 session')
    expect(formatPagesPerSession(24, 10)).toBe('2.4')
    expect(formatPagesPerSession(0, 0)).toBe('0')
    const md = buildMarkdownReport(profile, '7d', {
      ...emptyAnalyticsSummary(),
      pageviews: 12,
      visitors: 5,
      sessions: 5,
      topPages: [{ path: '/pricing', pageviews: 8, visitors: 4 }],
      countries: [{ code: 'US', name: 'United States', flag: '🇺🇸', count: 12, visitors: 5 }],
    })
    expect(md).toContain('## Soulence Law (7d)')
    expect(md).toContain('2.4 pages/session')
    expect(md).toContain('| `/pricing` | 8 | 4 |')

    expect(vitalOptimizationTip('LCP', 'good')).toBe('')
    expect(vitalOptimizationTip('LCP', 'poor')).toContain('Preload')
    expect(vitalOptimizationTip('CLS', 'needs-improvement')).toContain('width/height')

    const vitalsMd = buildVitalsMarkdownReport(profile, '30d', 'Desktop', [
      { metric: 'LCP', value: 4200, samples: 84, rating: 'poor' },
      { metric: 'CLS', value: 0.03, samples: 84, rating: 'good' },
    ])
    expect(vitalsMd).toContain('## Soulence Law Core Web Vitals (30d, Desktop)')
    expect(vitalsMd).toContain('### Recommended Fixes')
    expect(vitalsMd).toContain('**LCP**')
    expect(vitalsMd).not.toContain('**CLS**')

    const spark = buildLiveSparkline([2, 5, 3, 8, 6], 156, 36)
    expect(spark.linePath.startsWith('M')).toBe(true)
    expect(spark.areaPath.endsWith('Z')).toBe(true)
    expect(spark.maxVal).toBe(8)
  })

  it('groups countries into regional audience summaries', () => {
    const regions = groupCountriesByRegion([
      { code: 'US', name: 'United States', flag: '🇺🇸', count: 60, visitors: 40 },
      { code: 'CA', name: 'Canada', flag: '🇨🇦', count: 20, visitors: 15 },
      { code: 'DE', name: 'Germany', flag: '🇩🇪', count: 20, visitors: 12 },
    ])
    expect(regions[0]?.region).toBe('North America')
    expect(regions[0]?.countries).toBe(2)
    expect(regions[0]?.sharePct).toBe(80)
    expect(regions[1]?.region).toBe('Europe')
    expect(regions[1]?.sharePct).toBe(20)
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
          entryPages: [{ path: '/', entries: 1200 }],
          exitPages: [{ path: '/pricing', exits: 400 }],
          referrers: [{ source: 'github.com', pageviews: 600, visitors: 400 }],
          countries: [{ code: 'US', count: 800 }],
          regions: [{ code: 'US-CA', count: 320, visitors: 210 }],
          cities: [{ code: 'US-CA:San Diego', count: 140, visitors: 95 }],
          utmMediums: [{ name: 'cpc', count: 120 }],
          devices: [{ name: 'desktop', count: 3100 }, { name: 'mobile', count: 1100 }],
          browsers: [{ name: 'Chrome', count: 2400 }, { name: 'Safari', count: 1200 }],
          operatingSystems: [{ name: 'macOS', count: 2200 }],
          goals: [{ id: 'g1', name: 'Checkout', conversions: 18, revenueMinor: 49900 }],
          vitals: [
            { metric: 'CLS', value: 0.017, samples: 40 },
            { metric: 'FCP', value: 2100, samples: 40 },
            { metric: 'LCP', value: 4500, samples: 40 },
          ],
          vitalsByDevice: {
            desktop: [{ metric: 'LCP', value: 1900, samples: 25 }],
            mobile: [{ metric: 'LCP', value: 4200, samples: 15 }],
          },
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
    expect(dash.summary.entryPages[0]?.entries).toBe(1200)
    expect(dash.summary.exitPages[0]?.exits).toBe(400)
    expect(dash.summary.regions[0]?.name).toBe('CA, US')
    expect(dash.summary.cities[0]?.name).toBe('San Diego, CA')
    expect(dash.summary.utmMediums[0]?.medium).toBe('cpc')
    expect(dash.summary.goals[0]?.revenueMinor).toBe(49900)
    expect(dash.summary.goals[0]?.rate).toBe(1)
    expect(dash.summary.vitalsByDevice.desktop?.[0]?.rating).toBe('good')
    expect(dash.summary.vitalsByDevice.mobile?.[0]?.rating).toBe('poor')
  })

  it('builds referrer favicon URLs, custom date windows, bar geometry, and multi-site portfolio reports', async () => {
    expect(extractReferrerDomain('https://www.github.com/stacksjs/stacks')).toBe('github.com')
    expect(extractReferrerDomain('Direct')).toBeNull()
    expect(referrerFaviconUrl('https://analyticshq.org', 'github.com')).toBe('https://analyticshq.org/api/favicon?domain=github.com&format=raster')
    expect(referrerFaviconUrl('https://analyticshq.org', 'Direct')).toBe('')
    expect(referrerBrandColor('github.com')).toBe('#24292f')
    expect(referrerInitial('news.ycombinator.com')).toBe('N')

    const preset14 = buildCustomWindowPreset('14d', new Date('2026-05-20T12:00:00Z'))
    expect(preset14).toEqual({ from: '2026-05-06', to: '2026-05-20', label: 'Last 14d' })
    const presetMonth = buildCustomWindowPreset('month', new Date('2026-05-20T12:00:00Z'))
    expect(presetMonth.from).toBe('2026-05-01')
    expect(presetMonth.label).toBe('This Month')
    const custom = parseCustomDateWindow('2026-05-01', '2026-05-14')
    expect(custom?.from).toBe('2026-05-01')
    expect(custom?.to).toBe('2026-05-14')
    expect(custom?.label).toContain('May')
    expect(parseCustomDateWindow('2026-05-14', '2026-05-01')).toBeNull()
    expect(parseCustomDateWindow('bad-date', '2026-05-01')).toBeNull()

    const chart = buildTimeseriesChart(
      [
        { bucket: '2026-05-01', pageviews: 10, visitors: 6 },
        { bucket: '2026-05-02', pageviews: 25, visitors: 14 },
        { bucket: '2026-05-03', pageviews: 0, visitors: 0 },
      ],
      '7d',
      880,
      214,
      undefined,
      [
        { bucket: '2026-04-24', pageviews: 8, visitors: 5 },
        { bucket: '2026-04-25', pageviews: 20, visitors: 10 },
        { bucket: '2026-04-26', pageviews: 4, visitors: 2 },
      ],
    )
    expect(chart.points[0]?.barW).toBeGreaterThan(0)
    expect(chart.points[1]?.viewsBarH).toBeGreaterThan(chart.points[0]!.viewsBarH)
    expect(chart.points[1]?.visitorsBarH).toBeGreaterThan(0)
    expect(chart.points[1]?.prevBarH).toBeGreaterThan(0)
    expect(chart.points[2]?.viewsBarH).toBe(0)

    const portfolioFetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/v1/usage'))
        return Response.json({ meters: [] })
      if (url.includes('/api/v1/sites/alpha/summary')) {
        return Response.json({
          pageviews: 1200,
          visitors: 540,
          sessions: 610,
          bounceRate: 34,
          realtimeVisitors: 7,
          previous: { pageviews: 1000, visitors: 500, sessions: 550, bounceRate: 36, avgDurationSeconds: 80 },
          timeseries: [{ bucket: '2026-05-01', pageviews: 400, visitors: 200 }, { bucket: '2026-05-02', pageviews: 800, visitors: 340 }],
          vitals: [{ metric: 'LCP', value: 1800, samples: 20 }],
        })
      }
      if (url.includes('/api/v1/sites/beta/summary')) {
        return Response.json({
          pageviews: 300,
          visitors: 180,
          sessions: 210,
          bounceRate: 48,
          realtimeVisitors: 2,
          timeseries: [{ bucket: '2026-05-01', pageviews: 150, visitors: 90 }, { bucket: '2026-05-02', pageviews: 150, visitors: 90 }],
          vitals: [{ metric: 'LCP', value: 4400, samples: 12 }],
        })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const rows = await fetchPortfolioSummaries(
      [
        { id: 'a', name: 'Alpha', url: 'https://analyticshq.org', siteId: 'alpha', readKey: 'ahq_read_alpha', createdAt: '2026-05-01T00:00:00Z' },
        { id: 'b', name: 'Beta', url: 'https://analyticshq.org', siteId: 'beta', readKey: 'ahq_read_beta', createdAt: '2026-05-01T00:00:00Z' },
      ],
      '7d',
      portfolioFetcher,
      custom,
      2,
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]?.summary.pageviews).toBe(1200)
    expect(rows[0]?.pvDelta.label).toBe('+20%')
    expect(rows[0]?.vitalsPassing).toBe(1)
    expect(rows[0]?.sparkLine).toContain('M')
    expect(rows[1]?.vitalsPassing).toBe(0)
    const md = buildPortfolioMarkdownReport(rows, custom!.label)
    expect(md).toContain('AnalyticsHQ Portfolio')
    expect(md).toContain('Alpha')
    expect(md).toContain('Beta')
    expect(md).toContain('1.5k')
  })

  it('computes clamped map viewports for zoom and country focus and emits hoverable live sparkline points', () => {
    const world = { vx: 0, vy: 0, vw: 800, vh: 380 }
    const base = computeMapViewport(world, 1)
    expect(base.viewBox).toBe('0 0 800 380')
    expect(base.zoomScale).toBe(1)

    const zoomed = computeMapViewport(world, 2, { cx: 200, cy: 140 })
    expect(zoomed.vw).toBe(400)
    expect(zoomed.vh).toBe(190)
    expect(zoomed.vx).toBe(0)
    expect(zoomed.vy).toBe(45)
    expect(zoomed.zoomScale).toBe(0.5)

    // Clamps cleanly at extreme corners and upper zoom ceiling
    const corner = computeMapViewport(world, 9, { cx: 795, cy: 375 })
    expect(corner.vw).toBe(200)
    expect(corner.vh).toBe(95)
    expect(corner.vx).toBe(600)
    expect(corner.vy).toBe(285)

    const spark = buildLiveSparkline([2, 8, 5, 12], 156, 36)
    expect(spark.points).toHaveLength(4)
    expect(spark.points[0]?.value).toBe(2)
    expect(spark.points[3]?.value).toBe(12)
    expect(spark.points[3]?.x).toBe(spark.lastX)
    expect(spark.points[3]?.y).toBe(spark.lastY)
  })

  it('keeps native and desktop STX templates free of TypeScript non-null assertions and same-tag :for+:if', () => {
    const files = [
      'resources/native/desktop/Main.stx',
      'resources/native/desktop/MenuBarPopover.stx',
      'resources/native/desktop/Settings.stx',
      'resources/native/mobile/Overview.stx',
      'resources/native/mobile/Sources.stx',
      'resources/native/mobile/Realtime.stx',
      'resources/desktop/index.stx',
    ]
    for (const file of files) {
      const src = readFileSync(file, 'utf8')
      const scriptEnd = src.indexOf('</script>')
      const markup = scriptEnd >= 0 ? src.slice(scriptEnd + '</script>'.length) : src
      // Strip any trailing <script> / <style> blocks
      const templateOnly = markup.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '')
      expect(templateOnly, `${file} must not contain TS non-null assertion "!." in template expressions`).not.toMatch(/!\./)
      const tags = templateOnly.match(/<[A-Za-z][^>]*>/gs) ?? []
      for (const tag of tags) {
        const hasForAndIf = tag.includes(':for=') && tag.includes(':if=')
        expect(hasForAndIf, `${file} must not put :for and :if on the same tag: ${tag.slice(0, 120)}`).toBe(false)
      }
    }
  })
})

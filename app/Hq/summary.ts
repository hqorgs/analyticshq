import type { HqSite } from './adapter'
import type { LiveLocations, LivePoint } from '../Analytics/live'
import process from 'node:process'
import { db } from '@stacksjs/database'
import { openLiveStream, sharedSnapshot } from '../Analytics/realtime'
import { countryName, flag } from '../Support/dashboard-format'
import { num, text } from '../Support/rows'
import { sqlSiteStore } from './service'

const IS_PG = (process.env.DB_CONNECTION ?? 'postgres') === 'postgres'
const MAX_RANGE_MS = 366 * 86_400_000
const DEFAULT_RANGE_MS = 7 * 86_400_000

type Row = Record<string, unknown>

export interface AnalyticsSummaryPayload {
  site: { id: string, name: string }
  range: { from: string, to: string, granularity: 'hour' | 'day' }
  pageviews: number
  visitors: number
  sessions: number
  bounceRate: number
  avgDurationSeconds: number
  realtimeVisitors: number
  previous?: {
    pageviews: number
    visitors: number
    sessions: number
    bounceRate: number
    avgDurationSeconds: number
  }
  topPages: Array<{ path: string, pageviews: number, visitors: number }>
  entryPages?: Array<{ path: string, entries: number }>
  exitPages?: Array<{ path: string, exits: number }>
  referrers: Array<{ source: string, pageviews: number, visitors: number }>
  devices: Array<{ name: string, count: number }>
  browsers: Array<{ name: string, count: number }>
  operatingSystems?: Array<{ name: string, count: number }>
  countries: Array<{ code: string, name?: string, flag?: string, count: number, pageviews?: number, visitors?: number }>
  regions?: Array<{ code: string, count: number, visitors: number }>
  cities?: Array<{ code: string, count: number, visitors: number }>
  utmSources?: Array<{ name: string, count: number }>
  utmMediums?: Array<{ name: string, count: number }>
  utmCampaigns?: Array<{ name: string, count: number }>
  events?: Array<{ name: string, count: number, visitors: number }>
  goals?: Array<{ id: string, name: string, conversions: number, revenueMinor: number }>
  timeseries: Array<{ bucket: string, pageviews: number, visitors: number }>
  previousSeries?: Array<{ bucket: string, pageviews: number, visitors: number }>
  vitals: Array<{ metric: string, value: number, samples: number }>
  vitalsByDevice?: Record<string, Array<{ metric: string, value: number, samples: number }>>
  live?: {
    current: number
    where: LiveLocations
    points: LivePoint[]
    countries: Record<string, number>
  }
}

export interface AnalyticsSummaryDeps {
  findByReadKey: (readKey: string) => Promise<HqSite | null>
  loadSummary: (site: HqSite, from: Date, to: Date) => Promise<AnalyticsSummaryPayload>
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function bearerKey(headers: { get: (name: string) => string | null }): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec((headers.get('authorization') ?? '').trim())
  return match?.[1] ?? null
}

function query(sql: string, params: unknown[] = []): Promise<Row[]> {
  let i = 0
  return db.unsafe(IS_PG ? sql.replace(/\?/g, () => `$${++i}`) : sql, params)
}

export function resolveRange(url: string, now = new Date()): { from: Date, to: Date } {
  let searchParams: URLSearchParams
  try {
    searchParams = new URL(url, 'http://localhost').searchParams
  }
  catch {
    searchParams = new URLSearchParams()
  }

  const parsedTo = searchParams.get('to') ? new Date(searchParams.get('to')!) : now
  const to = Number.isNaN(parsedTo.getTime()) ? now : parsedTo

  const parsedFrom = searchParams.get('from') ? new Date(searchParams.get('from')!) : new Date(to.getTime() - DEFAULT_RANGE_MS)
  let from = Number.isNaN(parsedFrom.getTime()) ? new Date(to.getTime() - DEFAULT_RANGE_MS) : parsedFrom

  if (from.getTime() >= to.getTime())
    from = new Date(to.getTime() - DEFAULT_RANGE_MS)
  if (to.getTime() - from.getTime() > MAX_RANGE_MS)
    from = new Date(to.getTime() - MAX_RANGE_MS)

  return { from, to }
}

/** Zero-fill empty hourly/daily buckets so charts reflect quiet periods accurately. */
function densifySeries(
  rows: Array<{ bucket: string, pageviews: number, visitors: number }>,
  from: Date,
  to: Date,
  granularity: 'hour' | 'day',
): Array<{ bucket: string, pageviews: number, visitors: number }> {
  const byBucket = new Map(rows.map(r => [r.bucket, r]))
  const stepMs = granularity === 'hour' ? 3_600_000 : 86_400_000
  const sliceLen = granularity === 'hour' ? 13 : 10
  const out: Array<{ bucket: string, pageviews: number, visitors: number }> = []
  const maxSteps = 400
  let cursor = new Date(from.getTime())
  if (granularity === 'hour')
    cursor.setUTCMinutes(0, 0, 0)
  else
    cursor.setUTCHours(0, 0, 0, 0)
  let steps = 0
  while (cursor.getTime() <= to.getTime() && steps < maxSteps) {
    const key = cursor.toISOString().slice(0, sliceLen)
    const hit = byBucket.get(key)
    out.push(hit ?? { bucket: key, pageviews: 0, visitors: 0 })
    cursor = new Date(cursor.getTime() + stepMs)
    steps++
  }
  return out
}

export async function querySiteSummary(site: HqSite, from: Date, to: Date): Promise<AnalyticsSummaryPayload> {
  const fromIso = from.toISOString()
  const toIso = to.toISOString()
  const spanMs = to.getTime() - from.getTime()
  const prevFrom = new Date(from.getTime() - spanMs)
  const prevFromIso = prevFrom.toISOString()
  const spanHours = spanMs / 3_600_000
  const granularity: 'hour' | 'day' = spanHours <= 48 ? 'hour' : 'day'
  const bucketExpr = granularity === 'hour'
    ? 'substr(timestamp, 1, 13)'
    : 'substr(timestamp, 1, 10)'
  const vitalAgg = IS_PG ? 'percentile_disc(0.75) WITHIN GROUP (ORDER BY value)' : 'AVG(value)'

  const [
    totalsRows,
    prevTotalsRows,
    sessionRows,
    prevSessionRows,
    topPageRows,
    entryPageRows,
    exitPageRows,
    referrerRows,
    deviceRows,
    browserRows,
    osRows,
    countryRows,
    regionRows,
    cityRows,
    utmSourceRows,
    utmMediumRows,
    utmCampaignRows,
    eventRows,
    goalRows,
    seriesRows,
    prevSeriesRows,
    vitalRows,
    vitalDeviceRows,
    liveSnap,
  ] = await Promise.all([
    query(
      'SELECT COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp < ?',
      [site.id, prevFromIso, fromIso],
    ).catch(() => []),
    query(
      'SELECT COUNT(*) AS sessions, SUM(CASE WHEN is_bounce THEN 1 ELSE 0 END) AS bounces, AVG(duration) AS avg_duration FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at <= ?',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COUNT(*) AS sessions, SUM(CASE WHEN is_bounce THEN 1 ELSE 0 END) AS bounces, AVG(duration) AS avg_duration FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at < ?',
      [site.id, prevFromIso, fromIso],
    ).catch(() => []),
    query(
      'SELECT path, COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY path ORDER BY pageviews DESC LIMIT 20',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT entry_path AS path, COUNT(*) AS entries FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at <= ? AND entry_path IS NOT NULL AND entry_path <> \'\' GROUP BY entry_path ORDER BY entries DESC LIMIT 15',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT exit_path AS path, COUNT(*) AS exits FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at <= ? AND exit_path IS NOT NULL AND exit_path <> \'\' GROUP BY exit_path ORDER BY exits DESC LIMIT 15',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT COALESCE(NULLIF(referrer_source, \'\'), \'Direct\') AS source, COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY source ORDER BY pageviews DESC LIMIT 15',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COALESCE(NULLIF(device_type, \'\'), \'desktop\') AS name, COUNT(*) AS count FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY name ORDER BY count DESC LIMIT 6',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COALESCE(NULLIF(browser, \'\'), \'Unknown\') AS name, COUNT(*) AS count FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY name ORDER BY count DESC LIMIT 8',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COALESCE(NULLIF(os, \'\'), \'Unknown\') AS name, COUNT(*) AS count FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY name ORDER BY count DESC LIMIT 8',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT COALESCE(NULLIF(country, \'\'), \'Unknown\') AS code, COUNT(*) AS count, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY code ORDER BY count DESC LIMIT 250',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT region AS code, COUNT(*) AS count, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND region IS NOT NULL AND region <> \'\' GROUP BY region HAVING COUNT(DISTINCT visitor_id) >= 5 ORDER BY count DESC LIMIT 20',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT city AS code, COUNT(*) AS count, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND city IS NOT NULL AND city <> \'\' GROUP BY city HAVING COUNT(DISTINCT visitor_id) >= 5 ORDER BY count DESC LIMIT 20',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT utm_source AS name, COUNT(*) AS count FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND utm_source IS NOT NULL AND utm_source <> \'\' GROUP BY utm_source ORDER BY count DESC LIMIT 10',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT utm_medium AS name, COUNT(*) AS count FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND utm_medium IS NOT NULL AND utm_medium <> \'\' GROUP BY utm_medium ORDER BY count DESC LIMIT 10',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT utm_campaign AS name, COUNT(*) AS count FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND utm_campaign IS NOT NULL AND utm_campaign <> \'\' GROUP BY utm_campaign ORDER BY count DESC LIMIT 10',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      'SELECT name, COUNT(*) AS count, COUNT(DISTINCT visitor_id) AS visitors FROM custom_events WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY name ORDER BY count DESC LIMIT 12',
      [site.id, fromIso, toIso],
    ).catch(() => []),
    query(
      `SELECT g.id, g.name, COUNT(c.id) AS conversions, COALESCE(SUM(c.amount_minor), 0) AS revenue_minor
       FROM goals g
       LEFT JOIN conversions c ON c.goal_id = g.id AND c.site_id = g.site_id AND c.timestamp >= ? AND c.timestamp <= ?
       WHERE g.site_id = ? AND g.is_active = true
       GROUP BY g.id, g.name
       ORDER BY conversions DESC
       LIMIT 10`,
      [fromIso, toIso, site.id],
    ).catch(() => []),
    query(
      `SELECT ${bucketExpr} AS bucket, COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY bucket ORDER BY bucket ASC`,
      [site.id, fromIso, toIso],
    ),
    query(
      `SELECT ${bucketExpr} AS bucket, COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp < ? GROUP BY bucket ORDER BY bucket ASC`,
      [site.id, prevFromIso, fromIso],
    ).catch(() => []),
    query(
      `SELECT metric, ${vitalAgg} AS p75_value, COUNT(*) AS samples FROM web_vitals WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY metric ORDER BY metric ASC`,
      [site.id, fromIso, toIso],
    ),
    query(
      `SELECT COALESCE(NULLIF(device_type, ''), 'unknown') AS device, metric, ${vitalAgg} AS p75_value, COUNT(*) AS samples FROM web_vitals WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY device, metric ORDER BY device ASC, metric ASC`,
      [site.id, fromIso, toIso],
    ).catch(() => []),
    sharedSnapshot(site.id).catch(() => null),
  ])

  const pageviews = num(totalsRows[0]?.pageviews)
  const visitors = num(totalsRows[0]?.visitors)
  const sessions = num(sessionRows[0]?.sessions)
  const bounces = num(sessionRows[0]?.bounces)
  const bounceRate = sessions > 0 ? Math.round((bounces / sessions) * 1000) / 10 : 0
  const avgDurationSeconds = Math.round(num(sessionRows[0]?.avg_duration))

  const prevSessions = num(prevSessionRows[0]?.sessions)
  const prevBounces = num(prevSessionRows[0]?.bounces)
  const previous = {
    pageviews: num(prevTotalsRows[0]?.pageviews),
    visitors: num(prevTotalsRows[0]?.visitors),
    sessions: prevSessions,
    bounceRate: prevSessions > 0 ? Math.round((prevBounces / prevSessions) * 1000) / 10 : 0,
    avgDurationSeconds: Math.round(num(prevSessionRows[0]?.avg_duration)),
  }

  const realtimeVisitors = liveSnap ? liveSnap.current : 0
  const vitalsByDevice: Record<string, Array<{ metric: string, value: number, samples: number }>> = {}
  for (const r of vitalDeviceRows) {
    const dev = text(r.device) || 'unknown'
    if (!vitalsByDevice[dev])
      vitalsByDevice[dev] = []
    vitalsByDevice[dev].push({
      metric: text(r.metric) ?? '',
      value: Math.round(num(r.p75_value) * 1000) / 1000,
      samples: num(r.samples),
    })
  }

  const rawSeries = seriesRows.map(r => ({
    bucket: text(r.bucket) ?? '',
    pageviews: num(r.pageviews),
    visitors: num(r.visitors),
  }))
  const rawPrevSeries = prevSeriesRows.map(r => ({
    bucket: text(r.bucket) ?? '',
    pageviews: num(r.pageviews),
    visitors: num(r.visitors),
  }))

  return {
    site: { id: site.id, name: site.name },
    range: { from: fromIso, to: toIso, granularity },
    pageviews,
    visitors,
    sessions,
    bounceRate,
    avgDurationSeconds,
    realtimeVisitors,
    previous,
    topPages: topPageRows.map(r => ({
      path: text(r.path) ?? '/',
      pageviews: num(r.pageviews),
      visitors: num(r.visitors),
    })),
    entryPages: entryPageRows.map(r => ({
      path: text(r.path) ?? '/',
      entries: num(r.entries),
    })),
    exitPages: exitPageRows.map(r => ({
      path: text(r.path) ?? '/',
      exits: num(r.exits),
    })),
    referrers: referrerRows.map(r => ({
      source: text(r.source) ?? 'Direct',
      pageviews: num(r.pageviews),
      visitors: num(r.visitors),
    })),
    devices: deviceRows.map(r => ({
      name: text(r.name) ?? 'desktop',
      count: num(r.count),
    })),
    browsers: browserRows.map(r => ({
      name: text(r.name) ?? 'Unknown',
      count: num(r.count),
    })),
    operatingSystems: osRows.map(r => ({
      name: text(r.name) ?? 'Unknown',
      count: num(r.count),
    })),
    countries: countryRows.map((r) => {
      const code = text(r.code) || 'Unknown'
      const upper = code.toUpperCase()
      const validIso = /^[A-Z]{2}$/.test(upper)
      const count = num(r.count)
      return {
        code: validIso ? upper : code,
        name: validIso ? countryName(upper) : code,
        flag: validIso ? flag(upper) : '',
        count,
        pageviews: count,
        visitors: num(r.visitors),
      }
    }),
    regions: regionRows.map(r => ({
      code: text(r.code) ?? '',
      count: num(r.count),
      visitors: num(r.visitors),
    })),
    cities: cityRows.map(r => ({
      code: text(r.code) ?? '',
      count: num(r.count),
      visitors: num(r.visitors),
    })),
    utmSources: utmSourceRows.map(r => ({ name: text(r.name) ?? '', count: num(r.count) })),
    utmMediums: utmMediumRows.map(r => ({ name: text(r.name) ?? '', count: num(r.count) })),
    utmCampaigns: utmCampaignRows.map(r => ({ name: text(r.name) ?? '', count: num(r.count) })),
    events: eventRows.map(r => ({
      name: text(r.name) ?? '',
      count: num(r.count),
      visitors: num(r.visitors),
    })),
    goals: goalRows.map(r => ({
      id: text(r.id) ?? '',
      name: text(r.name) ?? '',
      conversions: num(r.conversions),
      revenueMinor: num(r.revenue_minor),
    })),
    timeseries: densifySeries(rawSeries, from, to, granularity),
    previousSeries: densifySeries(rawPrevSeries, prevFrom, new Date(from.getTime() - 1000), granularity),
    vitals: vitalRows.map(r => ({
      metric: text(r.metric) ?? '',
      value: Math.round(num(r.p75_value) * 1000) / 1000,
      samples: num(r.samples),
    })),
    vitalsByDevice,
    ...(liveSnap
      ? {
          live: {
            current: liveSnap.current,
            where: liveSnap.where,
            points: liveSnap.points,
            countries: Object.fromEntries(liveSnap.countries.map(c => [c.country, c.visitors])),
          },
        }
      : {}),
  }
}

export async function handleSiteSummaryRequest(
  request: { url: string, headers: { get: (name: string) => string | null } },
  siteId: string,
  deps: AnalyticsSummaryDeps = {
    findByReadKey: key => sqlSiteStore.findByReadKey(key),
    loadSummary: querySiteSummary,
  },
): Promise<Response> {
  const key = bearerKey(request.headers)
  if (!key)
    return json({ error: 'not_found' }, 404)

  const site = await deps.findByReadKey(key)
  if (!site || site.id !== siteId)
    return json({ error: 'not_found' }, 404)

  try {
    const { from, to } = resolveRange(request.url)
    const payload = await deps.loadSummary(site, from, to)
    return json(payload, 200)
  }
  catch {
    return json({ error: 'summary_unavailable' }, 500)
  }
}

/**
 * Machine read-key SSE endpoint (`GET /api/v1/sites/{siteId}/live`) for native
 * macOS, iOS, and Desktop Webview clients to receive live visitor updates.
 */
export async function handleSiteLiveStreamRequest(
  request: { headers: { get: (name: string) => string | null }, signal?: AbortSignal },
  siteId: string,
  findByReadKey: (readKey: string) => Promise<HqSite | null> = key => sqlSiteStore.findByReadKey(key),
): Promise<Response> {
  const key = bearerKey(request.headers)
  if (!key)
    return json({ error: 'not_found' }, 404)

  const site = await findByReadKey(key)
  if (!site || site.id !== siteId)
    return json({ error: 'not_found' }, 404)

  return openLiveStream(site.id)
}

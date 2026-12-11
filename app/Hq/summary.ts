import type { HqSite } from './adapter'
import process from 'node:process'
import { db } from '@stacksjs/database'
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
  topPages: Array<{ path: string, pageviews: number, visitors: number }>
  referrers: Array<{ source: string, pageviews: number, visitors: number }>
  devices: Array<{ name: string, count: number }>
  browsers: Array<{ name: string, count: number }>
  countries: Array<{ code: string, count: number }>
  timeseries: Array<{ bucket: string, pageviews: number, visitors: number }>
  vitals: Array<{ metric: string, value: number, samples: number }>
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

export async function querySiteSummary(site: HqSite, from: Date, to: Date): Promise<AnalyticsSummaryPayload> {
  const fromIso = from.toISOString()
  const toIso = to.toISOString()
  const realtimeFrom = new Date(Date.now() - 5 * 60_000).toISOString()
  const spanHours = (to.getTime() - from.getTime()) / 3_600_000
  const granularity: 'hour' | 'day' = spanHours <= 48 ? 'hour' : 'day'
  const bucketExpr = granularity === 'hour'
    ? 'substr(timestamp, 1, 13)'
    : 'substr(timestamp, 1, 10)'

  const [
    totalsRows,
    sessionRows,
    realtimeRows,
    topPageRows,
    referrerRows,
    deviceRows,
    browserRows,
    countryRows,
    seriesRows,
    vitalRows,
  ] = await Promise.all([
    query(
      'SELECT COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COUNT(*) AS sessions, SUM(CASE WHEN is_bounce THEN 1 ELSE 0 END) AS bounces, AVG(duration) AS avg_duration FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at <= ?',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ?',
      [site.id, realtimeFrom],
    ),
    query(
      'SELECT path, COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY path ORDER BY pageviews DESC LIMIT 12',
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT COALESCE(NULLIF(referrer_source, \'\'), \'Direct\') AS source, COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY source ORDER BY pageviews DESC LIMIT 10',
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
      'SELECT COALESCE(NULLIF(country, \'\'), \'Unknown\') AS code, COUNT(*) AS count FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY code ORDER BY count DESC LIMIT 10',
      [site.id, fromIso, toIso],
    ),
    query(
      `SELECT ${bucketExpr} AS bucket, COUNT(*) AS pageviews, COUNT(DISTINCT visitor_id) AS visitors FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY bucket ORDER BY bucket ASC`,
      [site.id, fromIso, toIso],
    ),
    query(
      'SELECT metric, AVG(value) AS avg_value, COUNT(*) AS samples FROM web_vitals WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? GROUP BY metric ORDER BY metric ASC',
      [site.id, fromIso, toIso],
    ),
  ])

  const pageviews = num(totalsRows[0]?.pageviews)
  const visitors = num(totalsRows[0]?.visitors)
  const sessions = num(sessionRows[0]?.sessions)
  const bounces = num(sessionRows[0]?.bounces)
  const bounceRate = sessions > 0 ? Math.round((bounces / sessions) * 1000) / 10 : 0
  const avgDurationSeconds = Math.round(num(sessionRows[0]?.avg_duration))
  const realtimeVisitors = num(realtimeRows[0]?.visitors)

  return {
    site: { id: site.id, name: site.name },
    range: { from: fromIso, to: toIso, granularity },
    pageviews,
    visitors,
    sessions,
    bounceRate,
    avgDurationSeconds,
    realtimeVisitors,
    topPages: topPageRows.map(r => ({
      path: text(r.path) ?? '/',
      pageviews: num(r.pageviews),
      visitors: num(r.visitors),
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
    countries: countryRows.map(r => ({
      code: text(r.code) ?? 'Unknown',
      count: num(r.count),
    })),
    timeseries: seriesRows.map(r => ({
      bucket: text(r.bucket) ?? '',
      pageviews: num(r.pageviews),
      visitors: num(r.visitors),
    })),
    vitals: vitalRows.map(r => ({
      metric: text(r.metric) ?? '',
      value: Math.round(num(r.avg_value) * 1000) / 1000,
      samples: num(r.samples),
    })),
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

  const { from, to } = resolveRange(request.url)
  const payload = await deps.loadSummary(site, from, to)
  return json(payload, 200)
}

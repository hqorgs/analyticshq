import type { EnhancedRequest } from '@stacksjs/bun-router'
import type { PlanFeatures, PlanLimits } from '../../config/plans'
import type { AlertChannel } from '../Alerts/delivery'
import type { SiteRole } from './access'
import type { AppClient } from './app-mode'
import type { VitalAggregate } from './vitals'
import process from 'node:process'
import { createHash, timingSafeEqual } from 'node:crypto'
import { Auth, authCookieName } from '@stacksjs/auth'
import { config } from '@stacksjs/config'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import privacy from '../../config/privacy'
import { featureUnavailableMessage, isUnlimited, limitReachedMessage } from '../../config/plans'
import { checkWebhookUrl } from '../Alerts/url-safety'
import { sendSiteInvite } from '../Mail/SiteInvite'
import { sameOrigin } from '../Support/origin'
import { SETTINGS_READ_KEY_NAME } from '../Support/read-key'
import { mintSiteToken, revokeSiteTokens, SITE_SCOPES, siteForToken } from '../Support/site-tokens'
import { readCookieValue } from '../Support/social'
import { tzCookie, validTimeZone } from '../Support/timezone'
import { listReachableSites, listSiteMembers, resolveSiteRole, satisfies, siteExists } from './access'
import { ALERT_CONDITIONS, ALERT_METRICS, isAlertCondition, isAlertMetric, isRelative } from './alerts'
import { appDimensions, declaresApp, hashInstall, mintAppSecret, readAppClient, withAppProperties } from './app-mode'
import { formatCount, renderBadge, renderSparkline, sanitizeLabel } from './badge'
import { capacityReport, coreCount, cpuLoadCheck, dbConnectionsCheck, disk, diskCheck, gatewayMemory, gatewayMemoryCheck, hostMemoryCheck, liveStreamsCheck, load15, loopbackConnections, loopbackPortsCheck, meminfo, portRangeSize } from './capacity'
import { CONNECT_MAX_ROWS, describeFields, parseFieldList, planQuery, shapeRow, shareTokenVerdict } from './connect'
import { checkDomainShape, snippetFor, verifyDomainDns } from './custom-domain'
import { planForSite, planForUser } from './entitlements'
import { preferencesFor, setPreferences } from './notify'
import { acceptTransfer, clearTransfer, clearTransferTo, offerTransfer, pendingTransfer } from './ownership'
import { clampWindow, retentionFloor } from './retention'
import { normalizeEnvironment } from './environment'
import { serializeEventProperties } from './event-properties'
import { estimateRows, FATHOM_MAX_ROWS_PER_REQUEST, FATHOM_MAX_UPLOAD_BYTES, FATHOM_PAGE_VIEW_PREFIX, FATHOM_SESSION_PREFIX, fathomBasename, fathomImportWarnings, readFathomExport, toRecords as fathomRecords } from './fathom-import'
import { readFathomZip } from './fathom-zip'
import { buildFilterSql, collectFilters, FILTER_COLUMNS, FILTER_OPS, MAX_FILTERS, MAX_PATTERN_LENGTH, mergeFilters, parseFilterKey, parseSegmentFilters, segmentPopulation, shouldSuppress, validateFilters } from './filters'
import { computeFunnel, FUNNEL_SCOPES, isFunnelScope, parseSteps, validateSteps } from './funnels'
import { buildInsert, GA_PAGE_VIEW_PREFIX, GA_SESSION_PREFIX, synthesizeRecord } from './ga-import'
import { fetchGa4History, importWarnings, normalizePropertyId, parseServiceAccountKey } from './ga4'
import { cityFromIp, geoPermits, regionFromIp } from './geo'
import { expiryFrom, hashToken, inviteRefusal, mintToken } from './invites'
import { checkInput } from '../Support/action-input'
import { formatMinor, normalizeCurrency, resolveConversionAmount, toMinorUnits } from './money'
import { liveStats, maxStreams, openLiveStream, pokeLive, sharedSnapshot } from './realtime'
import { foldRegions } from './regions'
import { clampWindowDays, evictSiteSalts, getVisitorSalt } from './salt'
import { buildSearchInsert, fetchSearchConsoleHistory, searchImportWarnings, searchRowId } from './search-console'
import { minSegmentSizeFor } from './segment-floor'
import { mintSiteId, normalizeSiteInput } from './sites'
import { cleanReferrer, clientIp, geoCountry, hashVisitor, isBot, parseUserAgent, randomId, referrerSource } from './tracking'
import { listVisitors, timelinesEnabled, VISITOR_LIST_LIMIT, visitorTimeline } from './visitors'
import { buildDeviceReport, buildReport, isVitalDevice, isVitalMetric, parseVitalsPayload, VITAL_THRESHOLDS } from './vitals'
/**
 * analyticshq — ingest + stats API.
 *
 * The public tracker (the static `public/script.js`) beacons page views and
 * custom events to `POST /collect`. The dashboard reads aggregates from the
 * `GET /api/sites/{siteId}/*` endpoints. All storage is PostgreSQL, queried
 * through bun-query-builder's `db`.
 *
 * Every route here must be reachable through the views server's proxy, which
 * forwards only `/api/*` and mutating methods (POST/PUT/PATCH/DELETE) to this
 * backend. A plain `GET` at the root would 404 against the STX views instead —
 * which is why the tracker is a static asset and `/health` lives under `/api`.
 */

/**
 * Postgres positional-placeholder shim. bun-query-builder's `db.unsafe()` passes
 * SQL through verbatim, and Postgres binds with `$1..$n`, not MySQL's `?`. Rewrite
 * each `?` to `$n` in order so the existing `?`-style queries — including the
 * dynamically-built filter fragments whose placeholder count varies — run
 * unchanged on Postgres. No-op on dialects that use `?` (sqlite/mysql). This is
 * the ONLY placeholder style used in this file; there are no literal `?` in any
 * SQL string, so the blanket replace is safe.
 */
const IS_PG = (process.env.DB_CONNECTION ?? 'postgres') === 'postgres'
/** One row as Postgres returns it: column name to value. Read with Number()/String(). */
type Row = Record<string, unknown>

function pgq(sql: string, params?: unknown[]): Promise<Row[]> {
  const bound = IS_PG ? ((): string => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`) })() : sql
  return db.unsafe(bound, params ?? [])
}

/** A text column's value, or null. Numbers and the like are spelled out, never guessed. */
function text(v: unknown): string | null {
  if (v == null)
    return null
  return typeof v === 'string' ? v : String(v)
}

/** A web_vitals aggregate row. `p75` stays null when nothing was measured. */
function toVitalAggregate(r: Row): VitalAggregate {
  return { metric: String(r.metric), p75: r.p75 == null ? null : Number(r.p75), samples: Number(r.samples) }
}

/**
 * The signed-in user the auth middleware stamped on the request, or null.
 *
 * The router types `_authenticatedUser` as unknown, so it is checked here once
 * rather than cast at every call site: an object with an id, or nothing.
 */
function authenticatedUser(request: HandlerRequest): { id: number | string, email?: string, name?: string } | null {
  const u = request._authenticatedUser
  if (typeof u !== 'object' || u === null || !('id' in u))
    return null
  const { id } = u as { id: unknown }
  if (typeof id !== 'number' && typeof id !== 'string')
    return null
  const email = 'email' in u && typeof u.email === 'string' ? u.email : undefined
  const name = 'name' in u && typeof u.name === 'string' ? u.name : undefined
  return { id, email, name }
}

/**
 * What the request-taking helpers below read. Structural, so the router's
 * precise per-path `RequestFor<'/api/sites/{siteId}/…'>` is assignable to it.
 */
interface HandlerRequest {
  query?: Record<string, string | string[]>
  params?: object
  headers: Headers
  _authenticatedUser?: unknown
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
}

// bun-router 0.1.26 types jsonBody as a JSON-value union. Every handler here
// takes a JSON object body (the router has parsed it) and checks each field
// itself, so read it as a record and narrow each field where it is used.
type AnalyticsRequest = Pick<EnhancedRequest, 'url' | 'headers' | 'params' | 'query' | '_authenticatedUser'> & {
  jsonBody?: Record<string, unknown> | null
}

type AnalyticsHandler = (request: AnalyticsRequest) => Response | Promise<Response>
const ANALYTICS_HANDLERS = new Map<string, AnalyticsHandler>()

const handlers = {
  get: (path: string, handler: AnalyticsHandler) => { ANALYTICS_HANDLERS.set(`GET ${path}`, handler) },
  post: (path: string, handler: AnalyticsHandler) => { ANALYTICS_HANDLERS.set(`POST ${path}`, handler) },
  patch: (path: string, handler: AnalyticsHandler) => { ANALYTICS_HANDLERS.set(`PATCH ${path}`, handler) },
  delete: (path: string, handler: AnalyticsHandler) => { ANALYTICS_HANDLERS.set(`DELETE ${path}`, handler) },
}

export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS })
}

const SAME_ORIGIN_EXEMPT = new Set(['POST /collect', 'POST /api/prefs/timezone'])

export async function handleAnalyticsRoute(key: string, request: AnalyticsRequest): Promise<Response> {
  const handler = ANALYTICS_HANDLERS.get(key)
  if (!handler)
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  // Guard cookie-authenticated mutations against cross-site/subdomain CSRF.
  if (/^(?:POST|PATCH|DELETE)\s/.test(key) && !SAME_ORIGIN_EXEMPT.has(key)) {
    const hasAuthHeader = Boolean(request.headers?.get?.('authorization')?.trim())
    const hasCookie = Boolean(request.headers?.get?.('cookie')?.trim())
    if (hasCookie && !hasAuthHeader && !sameOrigin(request))
      return json({ error: 'Forbidden' }, 403)
  }
  return handler(request)
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS },
  })
}

const MAX_WINDOW_DAYS = 366

/** Parse a `from`/`to` window from the query string, defaulting to last 7d and capping span. */
function window(req: { query?: Record<string, string | string[]> }): { from: string, to: string } {
  const now = new Date()
  const weekAgo = new Date(now.getTime() - 7 * 864e5)
  const rawFrom = typeof req.query?.from === 'string' ? req.query.from : ''
  const rawTo = typeof req.query?.to === 'string' ? req.query.to : ''
  const parsedFrom = rawFrom ? Date.parse(rawFrom) : Number.NaN
  const parsedTo = rawTo ? Date.parse(rawTo) : Number.NaN
  const toMs = Number.isFinite(parsedTo) ? parsedTo : now.getTime()
  let fromMs = Number.isFinite(parsedFrom) ? parsedFrom : (rawFrom ? weekAgo.getTime() : toMs - 7 * 864e5)
  if (fromMs > toMs)
    fromMs = toMs - 7 * 864e5
  if (toMs - fromMs > MAX_WINDOW_DAYS * 864e5)
    fromMs = toMs - MAX_WINDOW_DAYS * 864e5
  return {
    from: Number.isFinite(parsedFrom) && rawFrom.length <= 40 && fromMs === parsedFrom ? rawFrom : new Date(fromMs).toISOString(),
    to: Number.isFinite(parsedTo) && rawTo.length <= 40 ? rawTo : new Date(toMs).toISOString(),
  }
}

/**
 * How long a site's resolved retention floor is reused. Every dashboard load
 * asks a dozen report endpoints for the same site at once, and the plan behind
 * the floor changes only when a subscription does, so a minute of reuse turns
 * those dozen plan lookups into one.
 */
const FLOOR_TTL_MS = 60_000
const floorCache = new Map<string, { floor: string | null, at: number }>()

/** The oldest instant this site's plan lets a report include, or null for no limit (#50). */
async function siteRetentionFloor(siteId: string): Promise<string | null> {
  const key = String(siteId)
  const hit = floorCache.get(key)
  if (hit && Date.now() - hit.at < FLOOR_TTL_MS)
    return hit.floor
  const floor = retentionFloor((await planForSite(key)).limits)
  if (floorCache.size > 5000)
    floorCache.clear()
  floorCache.set(key, { floor, at: Date.now() })
  return floor
}

/**
 * `window()` with the site's plan applied: a Free site's reports start no
 * earlier than its retention window (#50), whatever range was asked for.
 */
async function siteWindow(req: { query?: Record<string, string | string[]> }, siteId: string): Promise<{ from: string, to: string }> {
  const { from, to } = clampWindow(window(req), await siteRetentionFloor(siteId))
  return { from, to }
}

/** The public widgets' window, clamped the same way. `days` stays what was asked, for the label. */
async function siteWidgetWindow(request: HandlerRequest, siteId: string): Promise<{ from: string, to: string, days: number }> {
  const asked = widgetWindow(request)
  const { from, to } = clampWindow(asked, await siteRetentionFloor(siteId))
  return { from, to, days: asked.days }
}

/**
 * Build the filter fragment for a request (#23).
 *
 * The grammar, the columns and the SQL now live in app/Analytics/filters.ts, so
 * saved segments and live query params are the same thing rather than two
 * spellings of it. This stays as the request-shaped adapter every report endpoint
 * already calls, which is why they all gained operators at once.
 *
 * Bare `?country=US` is still equality, so every existing dashboard link and
 * click-to-filter URL keeps working unchanged.
 *
 * Returns an `error` when the filters are unusable — an over-long pattern, an
 * unknown operator — so the endpoint can answer 400 rather than pass something
 * malformed to the database and turn it into a 500.
 */
function readFilters(req: { query?: Record<string, string | string[]> }): FilterResult {
  const specs = collectFilters(req.query ?? {})
  const validated = validateFilters(specs)
  if ('error' in validated)
    return { sql: '', params: [], count: 0, error: validated.error }
  return { ...buildFilterSql(specs), count: specs.length }
}

/** A parsed filter set: the SQL fragment, its parameters, and how many are active. */
interface FilterResult {
  sql: string
  params: unknown[]
  /** Number of active filters. Zero means unfiltered, which is never suppressed. */
  count: number
  error?: string
}

/**
 * Postgres SQLSTATE 2201B, `invalid_regular_expression`.
 *
 * Regex syntax is not validated before the query, on purpose. Postgres uses POSIX
 * regular expressions and JavaScript does not, so pre-checking with `new RegExp`
 * would reject valid patterns and accept invalid ones — a gate that is wrong in
 * both directions. Postgres is the authority on what it will accept, so it is
 * asked, and its complaint is turned into a 400 instead of an uncaught 500.
 *
 * The message is passed through because it describes the caller's own input
 * ("parentheses () not balanced") and is exactly what someone editing a pattern
 * needs to see. It reveals nothing about the data or the schema.
 */
function invalidPatternMessage(error: unknown): string | null {
  const e = error as { errno?: unknown, message?: unknown }
  if (String(e?.errno) !== '2201B')
    return null
  const message = String(e?.message ?? '')
  const detail = message.replace(/^[\s\S]*?invalid regular expression:\s*/i, '').trim()
  return detail || 'invalid pattern'
}

/**
 * Run a report query that carries user-supplied filters.
 *
 * Returns rows, or a ready-to-send 400 when the failure was a bad pattern.
 * Anything else is rethrown — a broken query of ours is not the caller's fault
 * and must not be reported as if it were.
 */
async function filteredQuery(sql: string, params: unknown[]): Promise<{ rows: Row[] } | { response: Response }> {
  try {
    return { rows: (await pgq(sql, params)) ?? [] }
  }
  catch (error) {
    const bad = invalidPatternMessage(error)
    if (bad)
      return { response: json({ error: `That pattern is not valid: ${bad}` }, 400) }
    throw error
  }
}

/**
 * Resolve `?segment=<id>` into filters and merge the request's own on top.
 *
 * Loaded per request rather than cached: a segment is small, this is one indexed
 * primary-key read, and a stale cache would show a reader the definition they
 * just edited rather than the one they saved.
 */
async function readFiltersWithSegment(request: HandlerRequest, siteId: string): Promise<FilterResult> {
  const segmentId = request.query?.segment
  if (typeof segmentId !== 'string' || !segmentId)
    return readFilters(request)

  // Scoped by site as well as id: a segment id from another site must not narrow
  // a report here, and must not reveal by its absence that it exists elsewhere.
  const row = (await pgq(`SELECT filters FROM segments WHERE id = ? AND site_id = ? LIMIT 1`, [segmentId, String(siteId)]))?.[0]
  if (!row)
    return { sql: '', params: [], count: 0, error: 'Segment not found' }

  const merged = mergeFilters(parseSegmentFilters(text(row.filters)), request.query ?? {})
  const specs = collectFilters(merged)
  const validated = validateFilters(specs)
  if ('error' in validated)
    return { sql: '', params: [], count: 0, error: validated.error }
  return { ...buildFilterSql(specs), count: specs.length }
}

/**
 * Withhold a filtered report that would describe too few people (#40).
 *
 * Returns a ready-to-send response when the segment is too small, else null.
 * `count` is how many filters are active, and it is why an unfiltered report is
 * never suppressed: the disclosure comes from narrowing, not from smallness.
 *
 * 422 rather than 200-with-a-flag, deliberately. A suppressed report returned as
 * a success carrying zeroes is indistinguishable from a real report of zero, and
 * every client that forgot to check the flag would quietly render "0 visitors"
 * as though it were measured. A status the client cannot ignore is the honest
 * shape for "this exists and you may not see it".
 *
 * The response says the threshold. It does not say the actual population, which
 * would hand back the very number the guard exists to withhold — "suppressed
 * because 1" is a disclosure.
 */
async function suppressedResponse(siteId: string, from: string, to: string, flt: FilterResult): Promise<Response | null> {
  const minimum = await minSegmentSizeFor(String(siteId))
  if (minimum <= 0 || flt.count === 0)
    return null

  const population = await segmentPopulation(String(siteId), from, to, flt, pgq)
  if (!shouldSuppress(minimum, flt.count, population))
    return null

  return json({
    error: `This segment matches fewer than ${minimum} visitors, so its reports are withheld to keep individuals unidentifiable.`,
    suppressed: true,
    minSegmentSize: minimum,
  }, 422)
}

/** Trim a UTM param to a non-empty varchar(255), or null when absent/blank. */
function utmParam(v: unknown): string | null {
  if (typeof v !== 'string')
    return null
  const t = v.trim()
  return t ? t.slice(0, 255) : null
}

// Clip a user-supplied string to the varchar(255) column width so an over-long value can't
// overflow the page_views insert — on Postgres an over-length varchar insert errors (22001),
// which would 500 the beacon and, via the sessions FK, drop the whole pageview. Used for
// referrer/title, which the tracker sends untruncated (UTMs already go through utmParam's cap).
function clip255(v: unknown): string | null {
  if (v == null)
    return null
  const s = String(v)
  return s.length > 255 ? s.slice(0, 255) : s
}

/**
 * Sites that opted into region or city geo, cached for a minute.
 *
 * ## Why there is a cache at all
 *
 * This is read on every single beacon, and it is the only thing on that path
 * that would need the `sites` row. An uncached `SELECT` here would add a round
 * trip to every page view on the internet's behalf to answer a question whose
 * answer changes when somebody ticks a checkbox.
 *
 * A minute of staleness is the cost, and it is the right direction: a site
 * owner who turns regions OFF keeps recording them for up to a minute, which is
 * visible and self-correcting, while `pgq` failing means recording none.
 *
 * Both flags come out of one row and one query, so opting into city costs the
 * ingest nothing that region did not already.
 */
const REGION_SITE_TTL_MS = 60_000
const MAX_SITE_CACHE = 5_000
const regionSites = new Map<string, { region: boolean, city: boolean, windowDays: number, at: number }>()

/** Drivers spell a Postgres boolean as `true`, `'t'` or `1`. Anything else is not a yes. */
function pgTrue(raw: unknown): boolean {
  return raw === true || raw === 't' || raw === 1
}

/**
 * The site's own geo opt-ins, cached. Says nothing about the install ceiling:
 * the callers below check that first, because it is free.
 *
 * FAILS CLOSED. Every path that is not an explicit `true` from the database
 * reads as off: no row, an unreadable column, a query that threw. The worst
 * case of getting this wrong in one direction is a gap in a breakdown, and in
 * the other it is recording sub-country location for a site that did not ask.
 */
async function siteGeoOptIns(siteId: string, query: CollectIo['query'] = pgq): Promise<{ region: boolean, city: boolean, windowDays: number }> {
  const now = Date.now()
  const hit = regionSites.get(siteId)
  if (hit && now - hit.at < REGION_SITE_TTL_MS)
    return hit

  // The visitor window rides in the same row and the same cache. It fails
  // closed the same way: anything but a readable number is 1, the daily reset.
  const rows = await query(
    `SELECT region_geo, city_geo, visitor_window_days FROM sites WHERE id = ? LIMIT 1`,
    [siteId],
  ).catch(() => null) as Array<{ region_geo?: unknown, city_geo?: unknown, visitor_window_days?: unknown }> | null

  if (rows === null)
    return { region: false, city: false, windowDays: 1 }

  const entry = { region: pgTrue(rows[0]?.region_geo), city: pgTrue(rows[0]?.city_geo), windowDays: clampWindowDays(rows[0]?.visitor_window_days), at: now }
  if (regionSites.size >= MAX_SITE_CACHE && !regionSites.has(siteId)) {
    const oldest = regionSites.keys().next().value
    if (oldest !== undefined)
      regionSites.delete(oldest)
  }
  regionSites.set(siteId, entry)
  return entry
}

/**
 * Has this site asked for region, on an install that permits it?
 *
 * Both halves, in that order, and the instance half first because it is free.
 * `geoPermits` ranks the levels, so an install whose ceiling is `'city'`
 * permits region too — the old `=== 'region'` check would have switched regions
 * OFF for every site the moment the ceiling was raised.
 *
 * A site that asked for city gets its region recorded as well. The city value
 * already carries the region in its prefix, so recording one without the other
 * would withhold nothing and only make the Regions panel disagree with the
 * Cities panel beside it.
 */
async function siteWantsRegion(siteId: string, query: CollectIo['query'] = pgq): Promise<boolean> {
  if (!geoPermits(privacy.geo.granularity, 'region'))
    return false
  const want = await siteGeoOptIns(siteId, query)
  return want.region || (want.city && geoPermits(privacy.geo.granularity, 'city'))
}

/**
 * Has this site asked for city, on an install that permits it? The same two
 * gates as region, one level finer, and a third that no flag can flip: the
 * database on disk has to carry cities, or `cityFromIp` returns null.
 */
async function siteWantsCity(siteId: string, query: CollectIo['query'] = pgq): Promise<boolean> {
  if (!geoPermits(privacy.geo.granularity, 'city'))
    return false
  return (await siteGeoOptIns(siteId, query)).city
}

/** Forget the cached opt-ins. Called when a site's setting changes, and by tests. */
export function resetRegionSiteCache(siteId?: string): void {
  if (siteId)
    regionSites.delete(siteId)
  else
    regionSites.clear()
}

/**
 * Goal-matching contract. A goal targets either a `pageview` (matched against
 * the page path) or an `event` (matched against the custom event name), using
 * one of three `match_type`s. Returns whether the current hit fires this goal.
 * NOTE: duration_minutes-based goals are out of scope this round (future work).
 */
interface GoalRow {
  id: string
  type: string | null
  pattern: string | null
  match_type: string | null
  value: number | null
  /** Revenue fallback when the event does not send its own amount (#22). */
  default_amount_minor: number | string | null
  currency: string | null
}

/** A goals row, read column by column. */
function toGoalRow(r: Row): GoalRow {
  const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v))
  return {
    id: String(r.id),
    type: text(r.type),
    pattern: text(r.pattern),
    match_type: text(r.match_type),
    value: num(r.value),
    default_amount_minor: r.default_amount_minor == null ? null : (typeof r.default_amount_minor === 'number' ? r.default_amount_minor : String(r.default_amount_minor)),
    currency: text(r.currency),
  }
}

function matchesGoal(
  goal: GoalRow,
  hit: { isPageview: boolean, path: string, eventName: string },
): boolean {
  const wantPageview = goal.type === 'pageview'
  // A pageview goal never matches an event hit, and vice-versa.
  if (wantPageview !== hit.isPageview)
    return false
  const subject = wantPageview ? hit.path : hit.eventName
  const pattern = goal.pattern ?? ''
  switch (goal.match_type) {
    case 'contains':
    return subject.includes(pattern)
    case 'starts_with':
    return subject.startsWith(pattern)
    case 'exact':
    default:
    return subject === pattern
  }
}

/**
 * Deterministic conversion id = sha256(session_id|goal_id), truncated. Combined
 * with insertOrIgnore (which emits `ON CONFLICT DO NOTHING` on the postgres
 * dialect), this enforces exactly one conversion per session per goal: a repeat
 * beacon in the same session recomputes the same id and the insert is a no-op.
 */
function conversionId(sessionId: string, goalId: string): string {
  return createHash('sha256').update(`${sessionId}|${goalId}`).digest('hex').slice(0, 32)
}

// ---------------------------------------------------------------------------
// Ingest
// ---------------------------------------------------------------------------

/** What `/collect` reads off a request: the parsed JSON body and the headers. */
export interface CollectRequest {
  jsonBody?: Record<string, unknown> | null
  headers: Headers
}

/**
 * Everything the ingest does to the outside world, in one place.
 *
 * The handler takes this as a parameter so a test can run the real `collect`
 * against rows held in memory. That is the only way to assert what a beacon
 * actually STORES (no IP, a stable id, the app's version) without a database,
 * and the tests that read this file as text cannot say any of it.
 */
export interface CollectIo {
  query: (sql: string, params?: unknown[]) => Promise<Row[]>
  insertOrIgnore: (table: CollectTable, values: Record<string, unknown>) => Promise<unknown>
  insert: (table: CollectTable, values: Record<string, unknown>) => Promise<unknown>
  /** The rotating visitor salt. Web traffic only: an app install never asks for it. */
  visitorSalt: (siteId: string, windowDays: number) => Promise<string>
  /** The site a presented key belongs to, when it is one of a site's own live keys. */
  siteOfKey: (presented: string) => Promise<string | null>
  now: () => Date
}

/** The tables the ingest writes through the query builder. */
type CollectTable = 'sites' | 'sessions' | 'page_views' | 'custom_events' | 'conversions'

const liveIo: CollectIo = {
  query: pgq,
  // The query builder answers in place now; the ingest's seam stays a promise
  // so a test double can still be asynchronous.
  insertOrIgnore: async (table, values) => db.insertOrIgnore(table, values),
  insert: async (table, values) => db.insertInto(table).values(values).execute(),
  visitorSalt: getVisitorSalt,
  siteOfKey: async presented => (await siteForToken(presented, SITE_SCOPES.read))?.siteId ?? null,
  now: () => new Date(),
}

/**
 * Sites in app mode, and each one's install secret, cached for a minute.
 *
 * Read ONLY when a beacon declares an app client, so the web path costs
 * nothing extra and cannot be broken by this query failing. A separate cache
 * from the geo opt-ins for the same reason.
 *
 * Only a yes is cached. A no is re-read on the next declared beacon, so an app
 * starts being accepted the moment its owner turns the setting on, in every
 * process, instead of answering 403 until a timer the owner cannot see runs
 * out. Turning it OFF can take up to a minute to reach other processes, which
 * is the same staleness the geo opt-ins accept.
 *
 * FAILS CLOSED: no row, the flag off, no secret, or a query that threw all
 * read as "not an app site".
 */
const APP_SITE_TTL_MS = 60_000
const appSites = new Map<string, { secret: string, at: number }>()

async function siteAppSecret(siteId: string, io: CollectIo): Promise<string | null> {
  const now = io.now().getTime()
  const hit = appSites.get(siteId)
  if (hit && now - hit.at < APP_SITE_TTL_MS)
    return hit.secret

  const rows = await io.query(`SELECT app_mode, app_secret FROM sites WHERE id = ? LIMIT 1`, [siteId]).catch(() => null)
  const secret = text(rows?.[0]?.app_secret)
  if (!rows || !pgTrue(rows[0]?.app_mode) || !secret) {
    appSites.delete(siteId)
    return null
  }
  if (appSites.size >= MAX_SITE_CACHE && !appSites.has(siteId)) {
    const oldest = appSites.keys().next().value
    if (oldest !== undefined)
      appSites.delete(oldest)
  }
  appSites.set(siteId, { secret, at: now })
  return secret
}

/** Forget the cached app-mode sites. Called when the setting changes, and by tests. */
export function resetAppSiteCache(siteId?: string): void {
  if (siteId)
    appSites.delete(siteId)
  else
    appSites.clear()
}

/** The rotating salt for a web visitor, at the site's own window. */
async function webVisitorSalt(siteId: string, io: CollectIo): Promise<string> {
  const { windowDays } = await siteGeoOptIns(String(siteId), io.query)
  return io.visitorSalt(String(siteId), windowDays)
}

/** The key in `Authorization: Bearer …`, or an empty string. */
function bearerOf(headers: Headers | undefined): string {
  return /^Bearer\s+(\S+)$/i.exec(headers?.get('authorization') ?? '')?.[1] ?? ''
}

/**
 * An event sent by the site's own server: a finished sign-up, a payment, the
 * first request on a key. Things no browser is there to report.
 *
 * A server's HTTP client looks like a script, so the bot filter drops it on
 * sight. What tells it from one is the site's own key (app/Support/read-key.ts),
 * which only the site's server holds. Anything wrong is answered with a 4xx and
 * a reason: a 204 that stores nothing is how these events went missing.
 *
 * It is a count and nothing more. There is no visitor behind it, so it makes no
 * session, adds nobody to the visitor numbers, and stores no address, location
 * or User-Agent. Each one is its own occurrence: ten sign-ups in a minute are
 * ten conversions, where ten clicks by one visitor would be one.
 */
async function collectServerEvent(siteId: string, presented: string, body: Record<string, unknown>, io: CollectIo): Promise<Response> {
  if (await io.siteOfKey(presented) !== siteId)
    return json({ error: 'That key is not one of this site\'s keys. Create one in the site settings.' }, 401)
  const event = typeof body.e === 'string' ? body.e.trim().slice(0, 128) : ''
  if (!event || event === 'pageview' || event === 'vitals')
    return json({ error: 'A server sends named events. Page views and Web Vitals come from the browser.' }, 400)

  let path = '/'
  try {
    path = clip255(new URL(String(body.u)).pathname) ?? '/'
  }
  catch { /* an event need not have a page */ }
  const id = randomId()
  const now = io.now().toISOString()
  try {
    await io.insert('custom_events', {
      id,
      site_id: siteId,
      session_id: null,
      visitor_id: null,
      name: event,
      properties: serializeEventProperties(event, body.p),
      path,
      environment: normalizeEnvironment(body.environment),
      timestamp: now,
    })
  }
  catch (err) {
    // The sender can try again, unlike a visitor who has left the page.
    log.warn('[collect] server event insert failed', err)
    return json({ error: 'The event could not be stored. Try again.' }, 503)
  }
  await recordConversions(io, { siteId, body, event, path, referrerSource: null, visitorId: null, sessionId: null, once: id, now })
  return new Response(null, { status: 204, headers: CORS })
}

/** Record a conversion for each of the site's goals this event matches, once per goal per `once`. */
async function recordConversions(io: CollectIo, input: {
  siteId: string
  body: Record<string, unknown>
  event: string
  path: string
  referrerSource: string | null
  visitorId: string | null
  sessionId: string | null
  once: string
  now: string
}): Promise<void> {
  const { siteId, body, event, path, referrerSource, visitorId, sessionId, once, now } = input
  // Wrapped in try/catch (and each
  // insert is insertOrIgnore + .catch) so a goals failure can never break the
  // pageview 204. Hot-path cost: one indexed SELECT per beacon (+ up to N tiny
  // insertOrIgnores); goals-per-site is small, so this is fine for now — cache
  // per-site active goals with a short TTL later if it ever matters.
  try {
    const isPageview = event === 'pageview'
    const goals = await io.query(
      `SELECT id, type, pattern, match_type, value, default_amount_minor, currency FROM goals WHERE site_id = ? AND is_active = true LIMIT 100`,
      [siteId],
    )

    // Only read the site's default currency when a goal actually matches — most
    // beacons are ordinary pageviews matching nothing, and this is the hot path.
    let siteCurrency: string | null = null
    let loadedSiteCurrency = false

    const eventProps = (body.p && typeof body.p === 'object') ? body.p as Record<string, unknown> : {}
    const eventCurrency = normalizeCurrency(eventProps.currency)
    const eventAmountRaw = eventProps.value ?? eventProps.revenue ?? eventProps.amount

    for (const goal of (goals ?? []).map(toGoalRow)) {
      if (!matchesGoal(goal, { isPageview, path, eventName: event }))
        continue

      if (!loadedSiteCurrency) {
        loadedSiteCurrency = true
        const row = (await io.query(`SELECT currency FROM sites WHERE id = ? LIMIT 1`, [siteId]))?.[0]
        siteCurrency = normalizeCurrency(row?.currency)
      }

      // Precedence lives in resolveConversionAmount so it can be tested without a
      // running server: event amount over goal default, event currency over the
      // goal's over the site's.
      const { amountMinor, currency } = resolveConversionAmount({
        eventAmount: eventAmountRaw,
        eventCurrency,
        goalDefaultMinor: goal.default_amount_minor,
        goalCurrency: goal.currency,
        siteCurrency,
      })

      // Deterministic id + ON CONFLICT DO NOTHING => once per goal per `once`. Stores the
      // amount, its currency, and this beacon's attribution + timestamp.
      await io.insertOrIgnore('conversions', {
        id: conversionId(once, goal.id),
        site_id: siteId,
        goal_id: goal.id,
        visitor_id: visitorId,
        session_id: sessionId,
        value: goal.value ?? null,
        // Currency is only stored alongside an amount. A currency with no amount
        // would create rows that group into a revenue report contributing nothing,
        // which reads as "this currency earned zero" rather than "no sale here".
        amount_minor: amountMinor,
        currency,
        path,
        referrer_source: referrerSource,
        utm_source: utmParam(body.utm_source)?.slice(0, 128) ?? null,
        utm_campaign: utmParam(body.utm_campaign)?.slice(0, 128) ?? null,
        timestamp: now,
      }).catch(() => {})
    }
  }
  catch { /* goals/conversions are best-effort; never block the beacon */ }
}

export async function collect(request: CollectRequest, io: CollectIo = liveIo): Promise<Response> {
  const body = request.jsonBody ?? {}
  const siteId = body.s
  if (!siteId)
    return json({ error: 'missing site' }, 400)

  const ua = request.headers?.get('user-agent') ?? ''

  // App mode (app/Analytics/app-mode.ts). A beacon that declares an app client
  // is checked against the SITE first: only a site whose owner turned app mode
  // on accepts it, and everything else is told so with a 4xx. Not the silent
  // 204 the bot path gives, because this caller is a developer wiring up their
  // own app, and a 204 that stores nothing is what sent them looking here.
  //
  // A valid declaration on an app site is the one way past the bot filter, and
  // it is decided BEFORE `isBot` runs: these clients send `Bun/1.3`, `undici`
  // or an Electron User-Agent, all of which the filter is right to drop from a
  // web site. The filter itself is untouched, and a beacon with no declaration
  // meets it exactly as before, on an app site too.
  let app: { client: AppClient, secret: string } | null = null
  const presented = bearerOf(request.headers)
  if (presented)
    return collectServerEvent(String(siteId), presented, body, io)
  if (declaresApp(body)) {
    const secret = await siteAppSecret(String(siteId), io)
    if (!secret)
      return json({ error: 'App mode is not enabled for this site. The site owner turns it on in the site settings, or with PATCH /api/sites/{siteId} and {"appMode": true}.' }, 403)
    const parsed = readAppClient(body.app)
    if ('error' in parsed)
      return json({ error: parsed.error }, 400)
    // Web Vitals are a browser measurement. Refused, not ignored, so an app
    // that sends them finds out.
    if (body.e === 'vitals')
      return json({ error: 'Web Vitals are not recorded in app mode' }, 400)
    app = { client: parsed.client, secret }
  }
  else if (isBot(ua)) {
    return new Response(null, { status: 204, headers: CORS })
  }

  // Global Privacy Control, enforced server-side as well as in the tracker (#8).
  //
  // Both halves are needed for different reasons. The client check stops the
  // request being made at all, which is what a visitor actually wants. This one
  // is the backstop: `Sec-GPC` is attached by the browser itself, so it still
  // arrives from an old cached copy of script.js, a self-hosted or proxied
  // tracker, or a hand-rolled beacon — none of which run our client code.
  //
  // 204, the same as the bot path: the tracker ignores the body, and an error
  // status would only invite a retry.
  if (privacy.respectDnt && (request.headers?.get('sec-gpc') === '1' || request.headers?.get('dnt') === '1'))
    return new Response(null, { status: 204, headers: CORS })

  const ip = clientIp(request.headers)
  // Per-site secret, not the UTC date (#9). One per day, or one per fixed block
  // of days on a site whose owner turned on visitor timelines. Memoised, so this
  // is a database round-trip once a window, not once a beacon.
  //
  // An app install is hashed from the id the app sent, under the site's own
  // secret, which does not rotate. Neither the IP nor the User-Agent goes in,
  // and the rotating salt is never asked for.
  const visitorId = app
    ? hashInstall(app.client.installId, String(siteId), app.secret)
    : hashVisitor(ip, ua, String(siteId), await webVisitorSalt(String(siteId), io))

  // The tracker's data-environment label (#60), on all three paths below.
  // Normalized or dropped to null here, never a reason to refuse the beacon.
  const environment = normalizeEnvironment(body.environment)

  // Core Web Vitals (#41), handled here and returned early.
  //
  // BEFORE the sessionization block on purpose. Vitals arrive as a second beacon
  // on every page view, so this path is now half of all ingest traffic — and it
  // needs no session: nothing in the vitals reports groups by one. Falling
  // through would spend an indexed SELECT per beacon computing a value that is
  // then discarded.
  //
  // It also must not reach the goal matcher below. A site is free to name a goal
  // "vitals", and a speed measurement silently recording a conversion would be a
  // very hard thing to explain from the dashboard.
  if (body.e === 'vitals') {
    // Operator kill switch. 204 rather than an error for the same reason the bot
    // and GPC paths do: the tracker ignores the body, and anything else invites
    // a retry of a beacon we have decided not to keep.
    if (!privacy.collect.webVitals)
      return new Response(null, { status: 204, headers: CORS })
    const samples = parseVitalsPayload(body.p)
    if (!samples.length)
      return new Response(null, { status: 204, headers: CORS })
    let vpath = '/'
    try {
      vpath = clip255(new URL(String(body.u)).pathname) ?? '/'
    }
    catch { /* keep '/' for a malformed or absent url */ }
    const vnow = io.now().toISOString()
    // Device class for the breakdown (#43): "is my site slow on mobile" is the
    // question people actually have, and it is usually the answer.
    //
    // Parsed here rather than borrowed from the visitor's pageview row, which
    // would mean a lookup joining a measurement back to a particular visit — the
    // linkage this table declines to store a session_id for. It is also the
    // cheap half of what the early return skips: a User-Agent regex is CPU, not
    // the indexed SELECT the sessionization block below would cost.
    const vdevice = parseUserAgent(ua).deviceType
    // Same self-registration as the pageview path: web_vitals FKs to sites, so a
    // site whose very first beacon is a vitals one would fail the constraint.
    await io.insertOrIgnore('sites', { id: String(siteId), created_at: vnow }).catch(() => {})
    // Raw INSERT, like segments and alerts, because web_vitals deliberately has
    // no model — see the note on the read routes below. One multi-row statement
    // rather than a loop: this fires on every page view, and five round-trips
    // where one will do is five times the ingest latency.
    if (samples.length) {
      const placeholders = samples.map(() => `(?, ?, ?, ?, ?, ?, ?, ?, ?)`).join(', ')
      const params = samples.flatMap(s => [randomId(), String(siteId), visitorId, vpath, s.metric, s.value, vnow, vdevice, environment])
      await io.query(`INSERT INTO web_vitals (id, site_id, visitor_id, path, metric, value, timestamp, device_type, environment) VALUES ${placeholders}`, params)
      // Never 500 the public beacon, matching every other insert on this path.
        .catch(() => {})
    }
    return new Response(null, { status: 204, headers: CORS })
  }

  // Server-side sessionization (no client storage → cookieless/consent-free, the point of a
  // privacy-first tracker): a session is one anonymous visitor's activity within a rolling
  // 30-minute inactivity window. Primary path: reuse the session id from this visitor's most
  // recent hit in the window (page_views(visitor_id) index). On a miss (or lookup failure) the
  // fallback id is DETERMINISTIC — sha256(site|visitor|30-min bucket) — NOT random, so two
  // concurrent first-hit beacons from one visitor (e.g. the load pageview + a pushState pv, or
  // a beacon during a DB blip) compute the SAME id and the sessions insertOrIgnore dedups them
  // into one session instead of racing into two. Accepted cookieless trade-offs (as in
  // Fathom/Plausible): a visitor whose IP changes mid-visit, or a visit crossing the daily
  // visitor-salt rotation at UTC midnight, starts a new session. This per-beacon lookup rides the
  // page_views(site_id, visitor_id) index on Postgres; cache the active session if it ever gets hot.
  const SESSION_WINDOW_MS = privacy.sessionWindowMinutes * 60 * 1000
  const sessionSince = new Date(io.now().getTime() - SESSION_WINDOW_MS).toISOString()
  const recentSession = (await io.query(
    `SELECT session_id FROM page_views WHERE site_id = ? AND visitor_id = ? AND timestamp >= ? ORDER BY timestamp DESC LIMIT 1`,
    [String(siteId), visitorId, sessionSince],
  ).catch(() => [])) as Array<{ session_id: string }>
  // An app can run for hours sending events and no screen views (a tray app
  // does), so its session is also looked for among its recent events. Web
  // traffic always opens with a page view and never needs the second read.
  if (app && !recentSession[0]?.session_id) {
    recentSession.push(...(await io.query(
      `SELECT session_id FROM custom_events WHERE site_id = ? AND visitor_id = ? AND timestamp >= ? ORDER BY timestamp DESC LIMIT 1`,
      [String(siteId), visitorId, sessionSince],
    ).catch(() => [])) as Array<{ session_id: string }>)
  }
  const sessionId = recentSession[0]?.session_id
    ? String(recentSession[0].session_id)
    : createHash('sha256').update(`${siteId}|${visitorId}|${Math.floor(io.now().getTime() / SESSION_WINDOW_MS)}`).digest('hex').slice(0, 32)
  const info = parseUserAgent(ua)
  // In app mode the User-Agent describes an HTTP library, not the person's
  // machine, so the dimensions come from what the app declared. They land in
  // the same columns, so Browsers, Operating systems and Devices cover app
  // traffic with no new report.
  const appInfo = app ? appDimensions(app.client) : null
  if (appInfo) {
    info.deviceType = appInfo.deviceType
    info.browser = appInfo.browser
    info.os = appInfo.os
  }
  // 'none' records no location at all. 'country' and 'region' both resolve the
  // country here; the difference between them is only whether a site is ALLOWED
  // to ask for more, which `siteWantsRegion` decides below.
  const country = privacy.geo.granularity !== 'none' ? geoCountry(request.headers, ip) : undefined
  const region = (await siteWantsRegion(String(siteId), io.query)) ? regionFromIp(ip) : undefined
  const city = (await siteWantsCity(String(siteId), io.query)) ? cityFromIp(ip) : undefined
  const now = io.now().toISOString()

  let url: URL | null = null
  try {
    url = typeof body.u === 'string' && body.u ? new URL(body.u) : null
  }
  catch { /* ignore malformed url */ }
  const path = clip255(url?.pathname) ?? '/'
  const source = referrerSource(typeof body.r === 'string' ? body.r : undefined)

  // Ensure the site row exists before any child insert. sessions, page_views,
  // custom_events and conversions all FK to sites.id, so a first-ever hit for a
  // site would otherwise fail the constraint (500). insertOrIgnore self-registers
  // the site on its first beacon and is a no-op on every hit after.
  await io.insertOrIgnore('sites', {
    id: String(siteId),
    created_at: now,
  }).catch(() => {})

  const clippedSource = source ? source.slice(0, 128) : null
  const clippedHost = url?.hostname ? url.hostname.slice(0, 128) : null
  const isNewSession = !recentSession[0]?.session_id

  // Create the session only when we did not already find an active session row.
  if (isNewSession) {
    await io.insertOrIgnore('sessions', {
      id: sessionId,
      site_id: String(siteId),
      visitor_id: visitorId,
      entry_path: path,
      exit_path: path,
      referrer: cleanReferrer(body.r),
      referrer_source: clippedSource,
      country: country ?? null,
      region: region ?? null,
      city: city ?? null,
      device_type: info.deviceType,
      browser: info.browser,
      os: info.os,
      page_view_count: 1,
      event_count: 0,
      is_bounce: true,
      duration: 0,
      started_at: now,
    }).catch(() => {})
  }

  const event = body.e ?? 'pageview'
  if (event === 'pageview') {
    await io.insert('page_views', {
      id: randomId(),
      site_id: String(siteId),
      session_id: sessionId,
      visitor_id: visitorId,
      path,
      hostname: clippedHost,
      referrer: cleanReferrer(body.r),
      referrer_source: clippedSource,
      utm_source: utmParam(body.utm_source),
      utm_medium: utmParam(body.utm_medium),
      utm_campaign: utmParam(body.utm_campaign),
      utm_content: utmParam(body.utm_content),
      utm_term: utmParam(body.utm_term),
      country: country ?? null,
      region: region ?? null,
      city: city ?? null,
      device_type: info.deviceType,
      browser: info.browser,
      browser_version: appInfo?.browserVersion ?? null,
      os: info.os,
      os_version: appInfo?.osVersion ?? null,
      is_unique: isNewSession,
      is_bounce: isNewSession,
      environment,
      timestamp: now,
    }).catch((err) => {
      log.warn('[collect] page_views insert failed', err)
    })
    if (!isNewSession) {
      await io.query(
        `UPDATE sessions
         SET exit_path = ?,
             ended_at = ?,
             page_view_count = COALESCE(page_view_count, 1) + 1,
             is_bounce = false,
             duration = GREATEST(0, EXTRACT(EPOCH FROM (?::timestamptz - started_at::timestamptz))::int)
         WHERE id = ? AND site_id = ?`,
        [path, now, now, sessionId, String(siteId)],
      ).catch(() => {})
    }
    // Open dashboards on this site see the visitor within a few hundred
    // milliseconds (app/Analytics/realtime.ts). A map lookup when nobody is
    // watching, which is almost always.
    pokeLive(String(siteId))
  }
  else {
    // Reserved auto-tracked events carry only their canonical URL, so grouping
    // stays stable even when a caller sends extra keys in a different order.
    // Optional metadata is bounded before it reaches the database.
    //
    // An app event also carries app_version, os and os_version, which is how
    // an event is broken down by release: custom_events has no dimension columns.
    const props = serializeEventProperties(event, app ? withAppProperties(body.p, app.client) : body.p)
    // .catch like the sites/sessions inserts above: a storage failure must
    // never turn the public beacon into a 500 response.
    await io.insert('custom_events', {
      id: randomId(),
      site_id: String(siteId),
      session_id: sessionId,
      visitor_id: visitorId,
      name: String(event).slice(0, 128),
      properties: props,
      path,
      environment,
      timestamp: now,
    }).catch(() => {})
    if (!isNewSession) {
      await io.query(
        `UPDATE sessions SET event_count = COALESCE(event_count, 0) + 1, ended_at = ? WHERE id = ? AND site_id = ?`,
        [now, sessionId, String(siteId)],
      ).catch(() => {})
    }
  }

  // Runs AFTER the session insert above so the conversions.session_id FK is
  // satisfied, and once per session per goal.
  await recordConversions(io, { siteId: String(siteId), body, event: String(event), path, referrerSource: clippedSource, visitorId, sessionId, once: sessionId, now })

  return new Response(null, { status: 204, headers: CORS })
}

handlers.post('/collect', request => collect(request))

// ---------------------------------------------------------------------------
// Stats (dashboard)
// ---------------------------------------------------------------------------

// Reads go through db.unsafe (parameterized): schema-independent, correct for
// GROUP BY aggregates, and skips the global soft-delete filter these tables
// don't participate in. Timestamps are stored as ISO strings, whose
// lexicographic order matches chronological order, so string range works.

// ---------------------------------------------------------------------------
// Ownership helpers (shared by the sites + goals management endpoints)
// ---------------------------------------------------------------------------

/**
 * The authenticated user's id, as set by the `auth` middleware. It caches the
 * resolved user on the request (`_authenticatedUser`) for both bearer and cookie
 * auth and 401s before the handler runs when neither is present — so on an
 * auth-guarded route this is populated. Returns a string for dialect-agnostic
 * comparison (owner_id is compared in JS, never bound into an int column).
 */
function authUserId(request: HandlerRequest): string | null {
  const id = authenticatedUser(request)?.id
  return id == null ? null : String(id)
}

/**
 * Ownership gate for the site-scoped management endpoints. Returns null when the
 * caller owns the site, otherwise a ready-to-return error Response:
 *   - 401 when no user is resolved (defense-in-depth; `.middleware('auth')` already guards)
 *   - 404 when the site row doesn't exist
 *   - 403 when the site is ownerless (self-registered via /collect — claimable
 *     only through POST /api/sites) or owned by someone else
 * Site ids are public (embedded in the tracking snippet), so distinguishing 404
 * from 403 leaks nothing sensitive.
 */
/**
 * Gate a site-scoped endpoint on a minimum role (#19).
 *
 * `viewer` reads reports, `admin` also changes settings/goals/share/members, and
 * `owner` alone destroys things. Every call site names the rank it needs, so the
 * requirement is readable at the endpoint rather than inferred from one shared
 * function that meant "owner" everywhere.
 *
 * 404 vs 403 is deliberate. A site that does not exist answers 404; a site that
 * exists but is not yours answers 403. That does leak existence to an
 * authenticated caller who guesses an id — but site ids are PUBLIC, they ship in
 * the tracking snippet on every page of a customer's site, so there is nothing to
 * conceal and collapsing the two would only make real 404s undebuggable. The
 * secret is the data, and that is what the role check protects.
 */
/**
 * Gate a site-scoped read on a viewer role, or on a read key issued for the
 * site (#67).
 *
 * Only the reads named on that issue call this — the stats summary, the time
 * series, and the top pages and referrers. Every other `/api/sites/{siteId}/*`
 * route keeps asking for a person, so a machine key reaches exactly the four
 * endpoints it was issued for rather than all forty-odd by default. Adding one
 * is calling this instead of requireSiteRole, deliberately one line per route.
 *
 * These four drop `.middleware('auth')`, which 401s before the handler and so
 * would refuse a key before it could be read. Nothing is lost: that middleware
 * was defence in depth behind requireSiteRole, which does the real check and
 * still answers 401 when no credential resolves.
 */
async function requireSiteRead(request: HandlerRequest, siteId: string): Promise<Response | null> {
  const authHeader = String(request.headers?.get?.('authorization') ?? '')
  const presented = authHeader.replace(/^Bearer\s+/i, '').trim()
  // A read key is a site token carrying `site:read` (app/Support/site-tokens.ts).
  const key = presented ? await siteForToken(presented, SITE_SCOPES.read) : null
  if (!key) {
    // Routes using requireSiteRead omit `.middleware('auth')` so machine keys
    // are not rejected before reaching this handler. Resolve human Bearer or
    // HttpOnly auth-token cookie credentials before delegating to requireSiteRole.
    if (!authUserId(request)) {
      const humanToken = presented || readCookieValue(request.headers?.get?.('cookie'), authCookieName())
      if (humanToken) {
        const user = await Auth.getUserFromToken(humanToken).catch(() => null)
        if (user) {
          Auth.setUser(user)
          ;(request as { _authenticatedUser?: unknown })._authenticatedUser = user
        }
      }
    }
    return requireSiteRole(request, siteId, 'viewer')
  }

  // A key for a different site answers 404, as an unknown site does: a caller
  // who cannot read a site should not learn that it exists.
  if (key.siteId !== String(siteId))
    return json({ error: 'unknown site' }, 404)
  if (!key.isActive)
    return json({ error: 'site inactive' }, 403)
  return null
}

async function requireSiteRole(request: HandlerRequest, siteId: string, required: SiteRole): Promise<Response | null> {
  const uid = authUserId(request)
  if (!uid)
    return json({ error: 'Unauthorized' }, 401)
  const role = await resolveSiteRole(uid, siteId)
  if (role == null) {
    if (!(await siteExists(siteId)))
      return json({ error: 'Site not found' }, 404)
    return json({ error: 'Forbidden' }, 403)
  }
  if (!satisfies(role, required))
    return json({ error: 'Forbidden' }, 403)
  return null
}

/** Destructive and ownership-transferring operations only. */
async function requireSiteOwner(request: HandlerRequest, siteId: string): Promise<Response | null> {
  return requireSiteRole(request, siteId, 'owner')
}

/**
 * Gate an action on the site being paid for.
 *
 * Answers **402 Payment Required**, not 403: the caller is permitted, the
 * account simply is not on a plan that includes this. That distinction is what
 * lets the dashboard render an upgrade prompt instead of a generic "forbidden",
 * so `upgradeUrl` rides along rather than making the client hardcode it.
 *
 * Composed with `requireSiteRole`, never instead of it — being a paying
 * customer is not permission to touch someone else's site. Call the role check
 * first so an outsider gets 403/404 and learns nothing about the owner's
 * billing.
 *
 * `count` is the number of the thing that already exists, so the same helper
 * covers both "this plan cannot do it at all" (limit 0) and a real ceiling.
 * Self-hosted resolves to an unlimited plan and never reaches the comparison.
 */
async function requirePlanAllows(siteId: string, resource: keyof PlanLimits, count: number): Promise<Response | null> {
  const { plan, limits } = await planForSite(siteId)
  const limit = limits[resource]
  if (isUnlimited(limit) || count < limit)
    return null

  return json({ error: limitReachedMessage(resource, limit, plan), plan, upgradeUrl: '/pricing' }, 402)
}

/**
 * Gate an action on the plan INCLUDING a capability, rather than on having room
 * left under a cap.
 *
 * Same 402 envelope as `requirePlanAllows`, so the dashboard's existing error
 * path needs nothing new, and the same composition rule: call the role check
 * first, so an outsider gets 403/404 and learns nothing about the owner's
 * billing.
 *
 * `=== true` rather than truthiness. A capability nobody declared reads as
 * `undefined`, and an entitlement that arrived malformed has to fail closed -
 * the boolean form of the reasoning in `isUnlimited`.
 */
async function requirePlanIncludes(siteId: string, feature: keyof PlanFeatures, error: string): Promise<Response | null> {
  const { plan, features } = await planForSite(siteId)
  if (features[feature] === true)
    return null

  return json({ error, plan, upgradeUrl: '/pricing' }, 402)
}

// ---------------------------------------------------------------------------
// Sites (management API)
// ---------------------------------------------------------------------------
// A logged-in user "adds a site" to get a tracking id they OWN. /collect
// self-registers unknown ids as ownerless shadow rows (ingest-only), which stay
// unmanageable until owned here. The id is minted server-side (random,
// unguessable) rather than caller-supplied, so nobody can claim an already-live
// public site-id embedded in someone else's tracking snippet.

handlers.get('/api/sites', async (request) => {
  const uid = authUserId(request)
  if (!uid)
    return json({ error: 'Unauthorized' }, 401)
  // Owned sites AND sites shared with this user (#19). Before memberships this
  // was `WHERE owner_id = ?`, which is why an invited member could authenticate,
  // hold a valid role, and still see an empty site list — the switcher reads this.
  // A platform admin gets every site on the install, each naming its owner.
  //
  // `role` comes back with each row so the dashboard can hide controls the user
  // cannot use. It is a convenience for the UI, never the check: every endpoint
  // re-resolves the role server-side.
  //
  // listReachableSites is the same function the dashboard's switcher reads, so
  // the two cannot give different answers to "which sites can I reach".
  const { platformAdmin, sites } = await listReachableSites(uid)
  return json({ sites, platformAdmin })
})

// ---------------------------------------------------------------------------
// Members (#19)
// ---------------------------------------------------------------------------
// Membership is by user id, resolved from an email address that must already
// have an account. Someone without one is invited instead — see the invites
// section below, which is what the dashboard actually uses. This endpoint stays
// as the direct grant for a caller who already knows the account exists.
//
// Granting access is a Pro feature, so both paths are gated. Leaving this one
// open would make the paywall a formality: the same access, one endpoint over.

/** How many people can already reach this site, counting invitations not yet redeemed. */
async function teammateCount(siteId: string): Promise<number> {
  const rows = await pgq(
    `SELECT
       (SELECT COUNT(*) FROM site_members WHERE site_id = ?) AS members,
       (SELECT COUNT(*) FROM site_invites WHERE site_id = ? AND accepted_at IS NULL) AS invites`,
    [String(siteId), String(siteId)],
  )
  const row = rows?.[0] ?? {}
  return Number(row.members ?? 0) + Number(row.invites ?? 0)
}

/**
 * How many invitations may be outstanding on one site at once (#45).
 *
 * This is an abuse ceiling, NOT a plan limit, and the two are kept apart on
 * purpose: plan limits are a commercial decision that we want to raise, and
 * raising one must never quietly raise this. Pro includes unlimited teammates,
 * so without a separate bound the sending side of this endpoint is unbounded —
 * and it sends real email, from our domain, to any address the caller names.
 *
 * The cost of that is not the mail bill, it is deliverability: bulk unsolicited
 * mail from our sending domain gets the domain blocklisted, and the mail that
 * then stops arriving is everyone's, including password resets.
 *
 * A rate limit alone does not cover it — 20 a minute, patiently, is still tens
 * of thousands. What actually distinguishes use from abuse is the *standing*
 * count: a real team has a handful of people who have not clicked accept yet.
 * Nobody legitimately has fifty.
 */
const MAX_PENDING_INVITES = 50

/** Invitations on this site that have been sent and not yet redeemed. */
async function pendingInviteCount(siteId: string): Promise<number> {
  const rows = await pgq(
    `SELECT COUNT(*) AS n FROM site_invites WHERE site_id = ? AND accepted_at IS NULL`,
    [String(siteId)],
  )
  return Number(rows?.[0]?.n ?? 0)
}

handlers.get('/api/sites/{siteId}/members', async (request) => {
  const siteId = request.params.siteId
  // Viewer, not admin: knowing who else can see a site is part of knowing whether
  // it is being shared, and a viewer who cannot see that has no way to notice.
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  return json({ members: await listSiteMembers(siteId) })
})

handlers.post('/api/sites/{siteId}/members', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const body = request.jsonBody ?? {}
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email)
    return json({ error: 'email is required' }, 400)
  const checked = await checkInput<{ role: SiteRole }>({ role: body.role }, { role: 'AssignableRole' })
  if (!checked.ok)
    return json({ error: checked.message }, 400)
  const { role } = checked.value

  const capped = await requirePlanAllows(siteId, 'teammates', await teammateCount(siteId))
  if (capped)
    return capped

  const users = await pgq(`SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1`, [email])
  const userId = users?.[0]?.id
  if (userId == null)
    return json({ error: 'No account with that email address. Send an invitation instead.' }, 404)

  // The owner is not a member row. Adding them would create a second, lower
  // answer to "what is their role", and resolveSiteRole takes the higher of the
  // two — so it would be silently inert rather than wrong. Rejecting says so.
  const site = (await pgq(`SELECT owner_id FROM sites WHERE id = ? LIMIT 1`, [String(siteId)]))?.[0]
  if (site?.owner_id != null && Number(site.owner_id) === Number(userId))
    return json({ error: 'The owner already has full access' }, 409)

  // Re-adding an existing member changes their role rather than erroring: the
  // primary key is (site_id, user_id), and "invite again with a different role"
  // is the obvious way to express a promotion.
  await pgq(
    `INSERT INTO site_members (site_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (site_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [String(siteId), Number(userId), role, new Date().toISOString()],
  )
  // Only an admin can be handed the site, so a demotion withdraws an offer (#48).
  if (role !== 'admin')
    await clearTransferTo(String(siteId), Number(userId))
  return json({ members: await listSiteMembers(siteId) })
})

// Issue (or replace) a site's read key. Admin-only.
//
// The credential a server presents to read this site's analytics without a
// person's account behind it (#67). Returned here and nowhere else: it is a
// secret, so it is shown once and afterwards the site only reports that a key
// exists and when it was last used. Losing it means issuing another, and the
// previous key stops working the moment that lands.
handlers.post('/api/sites/{siteId}/read-key', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  // Issuing from the dashboard REPLACES: every read key the site holds stops
  // working and one new key is answered, which is what the page says it does.
  // (`buddy hq:connect` adds a key instead, in app/Hq/adapter.ts, so a second
  // machine does not break the first.)
  await revokeSiteTokens(siteId, SITE_SCOPES.read)
  const created = await mintSiteToken(siteId, SITE_SCOPES.read, SETTINGS_READ_KEY_NAME)
  return json({ read_key: created.token })
})

// Revoke a site's read keys, all of them. Admin-only. Anything still
// presenting one is refused on its next request.
handlers.delete('/api/sites/{siteId}/read-key', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  await revokeSiteTokens(siteId, SITE_SCOPES.read)
  return json({ revoked: true })
})

handlers.delete('/api/sites/{siteId}/members/{userId}', async (request) => {
  const siteId = request.params.siteId
  const targetId = Number(request.params.userId)
  if (!Number.isInteger(targetId) || targetId <= 0)
    return json({ error: 'Invalid user id' }, 400)
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  // The owner has no membership row to delete, so this would report success while
  // changing nothing — the shape of "removed the owner" without doing it.
  const site = (await pgq(`SELECT owner_id FROM sites WHERE id = ? LIMIT 1`, [String(siteId)]))?.[0]
  if (site?.owner_id != null && Number(site.owner_id) === targetId)
    return json({ error: 'The owner cannot be removed' }, 409)

  await pgq(`DELETE FROM site_members WHERE site_id = ? AND user_id = ?`, [String(siteId), targetId])
  // A handover offered to them goes with their access (#48).
  await clearTransferTo(String(siteId), targetId)
  return json({ members: await listSiteMembers(siteId) })
})

// ---------------------------------------------------------------------------
// Your email for a site (#47)
// ---------------------------------------------------------------------------
// Everyone on a site gets its digest and its email alerts unless they switch
// them off here. Viewer and up, and only ever the caller's own switches: there
// is no user id in the path, so nobody can change somebody else's.

handlers.get('/api/sites/{siteId}/notifications', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  return json({ notifications: await preferencesFor(String(siteId), Number(authUserId(request))) })
})

handlers.patch('/api/sites/{siteId}/notifications', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const body = request.jsonBody ?? {}
  const checked = await checkInput<{ digest?: boolean, alerts?: boolean }>(
    { digest: body.digest, alerts: body.alerts },
    { digest: 'NotificationSwitch', alerts: 'NotificationSwitch' },
  )
  if (!checked.ok)
    return json({ error: `${checked.field} ${checked.message}` }, 400)
  const change: { digest?: boolean, alerts?: boolean } = {}
  if (typeof checked.value.digest === 'boolean')
    change.digest = checked.value.digest
  if (typeof checked.value.alerts === 'boolean')
    change.alerts = checked.value.alerts
  if (!Object.keys(change).length)
    return json({ error: 'Send digest, alerts, or both' }, 400)
  return json({ notifications: await setPreferences(String(siteId), Number(authUserId(request)), change) })
})

// ---------------------------------------------------------------------------
// Ownership transfer (#48)
// ---------------------------------------------------------------------------
// The owner offers the site to one of its admins, and that admin accepts or
// declines. The rules, including the plan check that keeps a paid site from
// landing on Free, live in app/Analytics/ownership.ts. These handlers decide
// only who may ask.

handlers.get('/api/sites/{siteId}/transfer', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  return json({ transfer: await pendingTransfer(String(siteId)) })
})

handlers.post('/api/sites/{siteId}/transfer', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteOwner(request, siteId)
  if (denied)
    return denied
  const checked = await checkInput<{ user_id: number }>({ user_id: (request.jsonBody ?? {}).user_id }, { user_id: 'TransferRecipient' })
  if (!checked.ok)
    return json({ error: checked.message }, 400)
  const result = await offerTransfer(String(siteId), Number(authUserId(request)), checked.value.user_id)
  if (!result.ok)
    return json({ error: result.error, ...(result.status === 402 ? { upgradeUrl: '/pricing' } : {}) }, result.status)
  return json({ transfer: await pendingTransfer(String(siteId)) })
})

// Withdrawn by the owner, or declined by the person it was offered to. Nobody
// else may touch it: another admin clearing it would be deciding for both.
handlers.delete('/api/sites/{siteId}/transfer', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  const uid = Number(authUserId(request))
  const pending = await pendingTransfer(String(siteId))
  if (!pending)
    return json({ transfer: null })
  const owner = await resolveSiteRole(String(uid), siteId) === 'owner'
  if (!owner && pending.toUserId !== uid)
    return json({ error: 'Only the owner or the person it was offered to can cancel a handover' }, 403)
  await clearTransfer(String(siteId))
  return json({ transfer: null })
})

handlers.post('/api/sites/{siteId}/transfer/accept', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  const result = await acceptTransfer(String(siteId), Number(authUserId(request)))
  if (!result.ok)
    return json({ error: result.error, ...(result.status === 402 ? { upgradeUrl: '/pricing' } : {}) }, result.status)
  return json({ owner: true, members: await listSiteMembers(siteId) })
})

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------
// The half #19 left for later, and named as the piece an agency notices missing:
// adding someone who does not have an account yet.
//
// The rule that makes this not an account-takeover flow is that redeeming an
// invitation NEVER creates an account. It requires an authenticated user whose
// address matches the invitation, so signing up happens through /register like
// anyone else's and the invitation only ever grants site access to an identity
// that already exists and has proven it controls that mailbox.
//
// Only a hash of the token is stored, it expires, and it is single use. See
// app/Analytics/invites.ts for the reasoning on each.

/** Pending invitations for a site. Never returns the hash — it is a credential. */
async function listSiteInvites(siteId: string): Promise<Array<Record<string, unknown>>> {
  const rows = await pgq(
    `SELECT i.id, i.email, i.role, i.created_at, i.expires_at, u.email AS invited_by_email
     FROM site_invites i
     LEFT JOIN users u ON u.id = i.invited_by
     WHERE i.site_id = ? AND i.accepted_at IS NULL
     ORDER BY i.created_at DESC`,
    [String(siteId)],
  )
  return (rows ?? []).map((r: Row) => ({
    id: Number(r.id),
    email: String(r.email),
    role: String(r.role),
    createdAt: r.created_at ?? null,
    expiresAt: r.expires_at ?? null,
    invitedBy: r.invited_by_email ?? null,
  }))
}

handlers.get('/api/sites/{siteId}/invites', async (request) => {
  const siteId = request.params.siteId
  // Viewer, matching the members list: who else is being given access is part of
  // knowing how widely a site is shared.
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  return json({ invites: await listSiteInvites(siteId) })
})

handlers.post('/api/sites/{siteId}/invites', async (request) => {
  const siteId = request.params.siteId
  // Role first, then plan. An outsider must get 403 without learning anything
  // about the owner's billing, and 402 would tell them the site exists and is
  // on the free plan.
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const capped = await requirePlanAllows(siteId, 'teammates', await teammateCount(siteId))
  if (capped)
    return capped

  // Abuse ceiling, checked separately from the plan (#45). 429 rather than 402:
  // this is not something upgrading fixes, and offering an upgrade here would be
  // selling a bigger outbox to whoever is filling it.
  if (await pendingInviteCount(siteId) >= MAX_PENDING_INVITES) {
    return json({
      error: `There are already ${MAX_PENDING_INVITES} invitations waiting to be accepted on this site. Revoke some before sending more.`,
    }, 429)
  }

  const body = request.jsonBody ?? {}
  const checked = await checkInput<{ email: string, role: SiteRole }>(
    { email: body.email, role: body.role },
    { email: 'InviteEmail', role: 'AssignableRole' },
  )
  if (!checked.ok)
    return json({ error: checked.message }, 400)
  const { email, role } = checked.value

  const site = (await pgq(`SELECT owner_id, name FROM sites WHERE id = ? LIMIT 1`, [String(siteId)]))?.[0]

  // Already reachable? Say so rather than sending a link that grants what they
  // have. Both checks are by address, which is what the sender typed.
  const existing = (await pgq(
    `SELECT u.id FROM users u
     WHERE LOWER(u.email) = ?
       AND (u.id = (SELECT owner_id FROM sites WHERE id = ?)
            OR EXISTS (SELECT 1 FROM site_members m WHERE m.site_id = ? AND m.user_id = u.id))
     LIMIT 1`,
    [email, String(siteId), String(siteId)],
  ))?.[0]
  if (existing)
    return json({ error: 'That address can already reach this site' }, 409)

  const token = mintToken()
  const now = new Date()
  // Re-inviting the same address reissues rather than accumulating: several live
  // tokens for one person is several chances to leak one, and the unique index on
  // (site_id, email) makes that the only representable state.
  await pgq(
    `INSERT INTO site_invites (site_id, email, role, token_hash, invited_by, created_at, expires_at, accepted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT (site_id, email) DO UPDATE SET
       role = EXCLUDED.role,
       token_hash = EXCLUDED.token_hash,
       invited_by = EXCLUDED.invited_by,
       created_at = EXCLUDED.created_at,
       expires_at = EXCLUDED.expires_at,
       accepted_at = NULL`,
    [String(siteId), email, role, hashToken(token), Number(authUserId(request)), now.toISOString(), expiryFrom(now)],
  )

  const inviter = (await pgq(`SELECT name, email FROM users WHERE id = ? LIMIT 1`, [Number(authUserId(request))]))?.[0]
  const expiresLabel = new Date(expiryFrom(now)).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })
  // Delivery is the whole point — the token exists nowhere else — so a failed
  // send is reported rather than swallowed. The row stays either way, so the
  // sender can retry from the pending list without it becoming a duplicate.
  const delivered = await sendSiteInvite({
    to: email,
    siteName: String(site?.name ?? siteId),
    invitedBy: text(inviter?.name) ?? text(inviter?.email),
    role,
    token,
    expiresLabel,
  }).catch(() => false)

  return json({ invites: await listSiteInvites(siteId), delivered }, delivered ? 200 : 502)
  // Ten a minute (#45). This is the only endpoint in the app that sends mail to
  // an address the caller chooses, so it is the one that can spend our sending
  // reputation. Ten is far above what inviting a team looks like and far below
  // what makes a mailing list worth building here. `/password/forgot`, the other
  // caller-addressed mail path, is capped at 3.
})

handlers.delete('/api/sites/{siteId}/invites/{inviteId}', async (request) => {
  const siteId = request.params.siteId
  const inviteId = Number(request.params.inviteId)
  if (!Number.isInteger(inviteId) || inviteId <= 0)
    return json({ error: 'Invalid invite id' }, 400)
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  // Scoped to the site in the DELETE itself rather than looked up and then
  // checked: an id from another site simply matches nothing.
  await pgq(
    `DELETE FROM site_invites WHERE id = ? AND site_id = ?`,
    [inviteId, String(siteId)],
  )
  return json({ invites: await listSiteInvites(siteId) })
})

/**
 * Redeem an invitation.
 *
 * Deliberately outside the `/api/sites/{siteId}` prefix: the token names the
 * site, and requiring the caller to also supply a site id would mean checking a
 * role they do not have yet. `tests/unit/api-authz.test.ts` gates that prefix on
 * naming a rank, which this correctly sits outside — like the widget and
 * connector routes.
 *
 * It DOES require authentication. That is the whole design: this endpoint grants
 * site access to an existing identity and never mints one, so there is no path
 * here from an unauthenticated address to an account.
 */
handlers.post('/api/invites/accept', async (request) => {
  const uid = authUserId(request)
  if (!uid)
    return json({ error: 'Unauthorized' }, 401)

  const token = String((request.jsonBody ?? {}).token ?? '')
  if (!token)
    return json({ error: 'This invitation is no longer valid' }, 404)

  const me = (await pgq(`SELECT id, email FROM users WHERE id = ? LIMIT 1`, [Number(uid)]))?.[0]
  if (!me)
    return json({ error: 'Unauthorized' }, 401)

  // Looked up BY HASH, so a token that is not in the table simply finds nothing
  // and no comparison happens. The stored value is never sent anywhere.
  const invite = (await pgq(
    `SELECT id, site_id, email, role, expires_at, accepted_at FROM site_invites WHERE token_hash = ? LIMIT 1`,
    [hashToken(token)],
  ))?.[0]

  const refusal = inviteRefusal(invite
    ? { email: String(invite.email), role: String(invite.role), expires_at: text(invite.expires_at), accepted_at: text(invite.accepted_at) }
    : null, me.email)
  if (refusal) {
    // One body and one status for every refusal. The server distinguishes them
    // so the page can offer "ask for a new one" on an expired link, but a holder
    // who was not the intended recipient learns only that it did not work —
    // never whether the token was real, or whose it was.
    return json({ error: 'This invitation is no longer valid', reason: refusal === 'expired' ? 'expired' : 'invalid' }, 404)
  }

  // Grant, then mark redeemed. In that order: if the second write fails the
  // worst case is a live token for access already granted, which the next
  // attempt makes idempotent. The reverse order could consume the invitation
  // while granting nothing.
  await pgq(
    `INSERT INTO site_members (site_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (site_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [String(invite.site_id), Number(me.id), String(invite.role), new Date().toISOString()],
  )
  await pgq(`UPDATE site_invites SET accepted_at = ? WHERE id = ?`, [new Date().toISOString(), Number(invite.id)])

  const site = (await pgq(`SELECT name FROM sites WHERE id = ? LIMIT 1`, [String(invite.site_id)]))?.[0]
  return json({ siteId: String(invite.site_id), siteName: site?.name ?? null, role: String(invite.role) })
  // The token is a bearer capability, so throttle guessing (#45). 256 bits makes
  // a search infeasible on arithmetic alone, but "infeasible" is a property of
  // the token length, and a bound that does not depend on that assumption costs
  // nothing. Nobody legitimately redeems twenty invitations a minute.
})

handlers.post('/api/sites', async (request) => {
  const uid = authUserId(request)
  if (!uid)
    return json({ error: 'Unauthorized' }, 401)

  const input = normalizeSiteInput(request.jsonBody ?? {})
  if ('error' in input)
    return json({ error: input.error }, 400)
  const { name, domain } = input

  // Two sites of the same name in one account render identically in every list,
  // and each carries its own tracking id, so the snippet you copy out is a coin
  // flip. Same rule loghq and bughq apply to projects.
  //
  // lower(), not ILIKE: ILIKE is Postgres-only and this also runs on SQLite.
  // Scoped to the owner, since two accounts may both track a site called "Blog".
  const clash = (await db.unsafe(
    'SELECT id FROM sites WHERE owner_id = $1 AND lower(name) = lower($2) LIMIT 1',
    [Number(uid), name],
  ))?.[0]
  if (clash)
    return json({ error: `You already have a site called "${name}".`, site: String(clash.id) }, 409)

  // The plan's site count (hqorgs/analyticshq#50). Checked here and nowhere
  // else, so an account already over the limit keeps every site it has and is
  // refused only a new one. 402 with the upgrade link, like requirePlanAllows.
  const { plan, limits } = await planForUser(Number(uid))
  if (!isUnlimited(limits.sites)) {
    const owned = (await db.unsafe(`SELECT COUNT(*) AS n FROM sites WHERE owner_id = $1`, [Number(uid)]))?.[0] as { n?: number | string } | undefined
    if (Number(owned?.n ?? 0) >= limits.sites)
      return json({ error: limitReachedMessage('sites', limits.sites, plan), plan, upgradeUrl: '/pricing' }, 402)
  }

  // Unguessable, server-minted id — never trust a caller-supplied one (that would
  // reopen the land-grab of a live public site-id).
  const id = mintSiteId(Number(uid), name)
  const now = new Date().toISOString()
  const domains = domain ? [domain] : []

  await db.insertInto('sites').values({
    id,
    name,
    domains: JSON.stringify(domains),
    timezone: 'UTC',
    is_active: true,
    owner_id: Number(uid),
    settings: '{}',
    created_at: now,
    updated_at: now,
  }).execute()

  return json({ site: { id, name, domains, owner_id: Number(uid) } }, 201)
})

/** True when `tz` is an IANA time zone the runtime accepts (for per-site tz). */
function isValidTimeZone(tz: string): boolean {
  try {
    // eslint-disable-next-line no-new
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  }
  catch {
    return false
  }
}

// Rename / edit a site (name, domains, timezone). Owner-scoped, partial update.
handlers.patch('/api/sites/{siteId}', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const body = request.jsonBody ?? {}
  const sets: string[] = []
  const params: unknown[] = []

  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 255)
    if (!name)
      return json({ error: 'name cannot be empty' }, 400)
    sets.push('name = ?')
    params.push(name)
  }
  if (Array.isArray(body.domains)) {
    const domains = body.domains
      .filter((d: unknown): d is string => typeof d === 'string')
      .map((d: string) => d.trim().slice(0, 255))
      .filter(Boolean)
    sets.push('domains = ?')
    params.push(JSON.stringify(domains))
  }
  if (typeof body.timezone === 'string') {
    if (!isValidTimeZone(body.timezone))
      return json({ error: 'invalid timezone' }, 400)
    sets.push('timezone = ?')
    params.push(body.timezone)
  }
  // Default currency for revenue events that arrive without one (#22). Empty
  // string clears it, which is not the same as omitting the field: omitting means
  // "leave it alone", and without the distinction there is no way to unset it.
  if (body.currency !== undefined) {
    if (body.currency === null || body.currency === '') {
      sets.push('currency = ?')
      params.push(null)
    }
    else {
      const currency = normalizeCurrency(body.currency)
      if (!currency)
        return json({ error: 'currency must be a 3-letter ISO 4217 code' }, 400)
      sets.push('currency = ?')
      params.push(currency)
    }
  }
  // Email digest opt-in (#14). Read by app/Jobs/SendAnalyticsDigest.ts.
  //
  // It rides in `settings` rather than a column of its own, the way share_token
  // does, so adding a preference needs no migration. 'off' DELETES the key rather
  // than storing a falsy value: absent is what the job treats as off, so one
  // spelling of "no mail" cannot disagree with another.
  //
  // Read-modify-write on a JSON blob is last-write-wins against a concurrent
  // share-token rotation. Both are owner-only, deliberate, single-user actions, so
  // the race needs two tabs and a coincidence; a jsonb column would be the real
  // answer if this column ever gets a third writer.
  if (typeof body.digest === 'string') {
    const value = body.digest.trim().toLowerCase()
    if (!['weekly', 'monthly', 'off'].includes(value))
      return json({ error: 'digest must be weekly, monthly or off' }, 400)
    const settings = await readSiteSettings(siteId)
    if (value === 'off')
      delete settings.digest
    else settings.digest = value
    sets.push('settings = ?')
    params.push(JSON.stringify(settings))
  }

  // Region (state/province) geo, off by default (#7 revisited).
  //
  // OWNER, not admin, unlike everything above it. The rest of this route is
  // configuration — a name, a timezone, a currency — and this one changes what
  // the product records about the people who visit. That is the site owner's
  // call to make and not a delegated one, the same line the Fathom import draws.
  //
  // REFUSED RATHER THAN STORED when the install does not permit it. A setting
  // that saves, reads back as on, and records nothing is worse than an error: it
  // sends the owner looking at their snippet, their DNS and their ad blocker for
  // a reason that was in config/privacy.ts the whole time.
  if (body.regionGeo !== undefined) {
    if (typeof body.regionGeo !== 'boolean')
      return json({ error: 'regionGeo must be true or false' }, 400)
    const notOwner = await requireSiteOwner(request, siteId)
    if (notOwner)
      return notOwner
    if (body.regionGeo === true && !geoPermits(privacy.geo.granularity, 'region')) {
      return json({
        error: 'This install records country only. Region geolocation has to be permitted for the whole install before a site can turn it on. Set geo.granularity to "region" in config/privacy.ts.',
      }, 409)
    }
    sets.push('region_geo = ?')
    params.push(body.regionGeo)
  }

  // City geo, on exactly the terms region has: owner-only, refused with a 409
  // on an install whose ceiling does not reach it, and off until asked for.
  if (body.cityGeo !== undefined) {
    if (typeof body.cityGeo !== 'boolean')
      return json({ error: 'cityGeo must be true or false' }, 400)
    const notOwner = await requireSiteOwner(request, siteId)
    if (notOwner)
      return notOwner
    if (body.cityGeo === true && !geoPermits(privacy.geo.granularity, 'city')) {
      return json({
        error: 'This install does not record cities. City geolocation has to be permitted for the whole install before a site can turn it on. Set geo.granularity to "city" in config/privacy.ts.',
      }, 409)
    }
    sets.push('city_geo = ?')
    params.push(body.cityGeo)
  }

  // Visitor timelines: keep one visitor id for a fixed block of days instead of
  // one day (app/Analytics/salt.ts). Owner-only and refused with a 409 above the
  // install's ceiling, on the same terms as the geo opt-ins, because it changes
  // what the product can say about one person.
  //
  // Turning it OFF deletes the site's long-window salts right away, so the ids
  // already recorded stop being linkable today rather than when the block would
  // have ended. The daily purge would get there too, a day later.
  let timelinesOff = false
  if (body.visitorTimelines !== undefined) {
    if (typeof body.visitorTimelines !== 'boolean')
      return json({ error: 'visitorTimelines must be true or false' }, 400)
    const notOwner = await requireSiteOwner(request, siteId)
    if (notOwner)
      return notOwner
    if (body.visitorTimelines === true && privacy.maxVisitorWindowDays < 2) {
      return json({
        error: 'This install resets every visitor id daily. Visitor timelines have to be permitted for the whole install first. Set maxVisitorWindowDays in config/privacy.ts.',
      }, 409)
    }
    sets.push('visitor_window_days = ?')
    params.push(body.visitorTimelines ? clampWindowDays(privacy.maxVisitorWindowDays) : 1)
    timelinesOff = body.visitorTimelines === false
  }

  // App mode: accept events from a declared native or desktop app
  // (app/Analytics/app-mode.ts). Owner-only, on the same reasoning as the geo
  // and timeline opt-ins: it changes what the product records about people,
  // here by keeping one id per install for as long as the setting stays on.
  //
  // Turning it ON mints the site's install secret, and keeps the one it has if
  // it is already on, so sending `true` twice does not turn every install into
  // a new visitor. Turning it OFF deletes the secret in the same statement:
  // the ids already recorded stay in the reports, and nothing can tie one back
  // to an install id again. Turning it on later starts every install fresh.
  if (body.appMode !== undefined) {
    if (typeof body.appMode !== 'boolean')
      return json({ error: 'appMode must be true or false' }, 400)
    const notOwner = await requireSiteOwner(request, siteId)
    if (notOwner)
      return notOwner
    sets.push('app_mode = ?')
    params.push(body.appMode)
    if (body.appMode) {
      sets.push('app_secret = COALESCE(app_secret, ?)')
      params.push(mintAppSecret())
    }
    else {
      sets.push('app_secret = NULL')
    }
  }

  if (!sets.length)
    return json({ error: 'nothing to update' }, 400)

  sets.push('updated_at = ?')
  params.push(new Date().toISOString())
  params.push(String(siteId))
  await pgq(`UPDATE sites SET ${sets.join(', ')} WHERE id = ?`, params)
  if (timelinesOff) {
    // Delete <= today so a 30-day salt whose block started today is also destroyed,
    // and evict the in-process salt cache immediately.
    await pgq(`DELETE FROM visitor_salts WHERE site_id = ? AND salt_date <= ?`, [String(siteId), new Date().toISOString().slice(0, 10)])
    evictSiteSalts(String(siteId))
  }
  // The ingest caches this site's region opt-in for a minute. Dropping the entry
  // here makes turning it OFF take effect on the next beacon rather than at the
  // end of a TTL the owner cannot see.
  resetRegionSiteCache(String(siteId))
  resetAppSiteCache(String(siteId))
  // `app_secret` is deliberately not in this list, or in any response.
  const rows = await pgq(`SELECT id, name, domains, timezone, is_active, region_geo, city_geo, visitor_window_days, app_mode FROM sites WHERE id = ? LIMIT 1`, [String(siteId)])
  return json({ site: rows?.[0] ?? null })
})

// Delete a site and cascade-erase all of its data (events + goals + salts + the row).
handlers.delete('/api/sites/{siteId}', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteOwner(request, siteId)
  if (denied)
    return denied
  const deleted = await eraseRows(siteId)
  const goals = await pgq(`DELETE FROM goals WHERE site_id = ? RETURNING 1`, [String(siteId)])
  deleted.goals = Array.isArray(goals) ? goals.length : 0
  await pgq(`DELETE FROM visitor_salts WHERE site_id = ?`, [String(siteId)]).catch(() => {})
  evictSiteSalts(String(siteId))
  // Its read keys before the row: a key for a site that no longer exists must
  // not stay live in the framework's token table.
  await revokeSiteTokens(String(siteId), SITE_SCOPES.read)
  await pgq(`DELETE FROM site_principals WHERE site_id = ?`, [String(siteId)])
  await pgq(`DELETE FROM sites WHERE id = ?`, [String(siteId)])
  return json({ ok: true, deleted })
})

// ---------------------------------------------------------------------------
// Goals (management API)
// ---------------------------------------------------------------------------

const GOAL_TYPES = new Set(['pageview', 'event'])
const GOAL_MATCH_TYPES = new Set(['exact', 'contains', 'starts_with'])

handlers.get('/api/sites/{siteId}/goals', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const rows = await pgq(
    `SELECT id, site_id, name, type, pattern, match_type, value, default_amount_minor, currency, is_active
    FROM goals WHERE site_id = ? ORDER BY created_at DESC`,
    [siteId],
  )
  return json({ goals: rows ?? [] })
})

handlers.post('/api/sites/{siteId}/goals', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  const body = request.jsonBody ?? {}
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 255) : ''
  const type = String(body.type ?? '')
  const pattern = typeof body.pattern === 'string' ? body.pattern.trim().slice(0, 255) : ''
  const matchType = String(body.match_type ?? 'exact')
  const value = body.value == null || body.value === '' ? null : Number(body.value)

  if (!name)
    return json({ error: 'name is required' }, 400)
  if (!GOAL_TYPES.has(type))
    return json({ error: 'type must be pageview or event' }, 400)
  if (!GOAL_MATCH_TYPES.has(matchType))
    return json({ error: 'match_type must be exact, contains, or starts_with' }, 400)
  if (!pattern)
    return json({ error: 'pattern is required' }, 400)
  if (value != null && !Number.isFinite(value))
    return json({ error: 'value must be a finite number' }, 400)

  // Revenue default (#22). Stored as minor units so nothing downstream has to
  // guess whether "50" meant dollars or cents — the ambiguity the legacy `value`
  // column above still carries, and the reason it is left alone rather than
  // reinterpreted.
  const currency = body.currency == null || body.currency === '' ? null : normalizeCurrency(body.currency)
  if (body.currency != null && body.currency !== '' && !currency)
    return json({ error: 'currency must be a 3-letter ISO 4217 code' }, 400)

  let defaultAmountMinor: number | null = null
  if (body.default_amount != null && body.default_amount !== '') {
    if (!currency)
      return json({ error: 'a default_amount needs a currency' }, 400)
    defaultAmountMinor = toMinorUnits(body.default_amount, currency)
    if (defaultAmountMinor == null)
      return json({ error: 'default_amount is not a valid amount' }, 400)
  }

  // Cap active goals per site to bound the /collect matching loop (defense-in-depth).
  const activeCount = (await pgq(`SELECT COUNT(*) AS n FROM goals WHERE site_id = ? AND is_active = true`, [String(siteId)]))?.[0]?.n
  if (Number(activeCount ?? 0) >= 50)
    return json({ error: 'active goal limit reached (50)' }, 409)

  // The ownership guard already proved the site row exists (and is ours), so the
  // goals.site_id FK is satisfied without a self-register here.
  const id = randomId()
  await db.insertInto('goals').values({
    id,
    site_id: String(siteId),
    name,
    type,
    pattern,
    match_type: matchType,
    value,
    default_amount_minor: defaultAmountMinor,
    currency,
    is_active: true,
  }).execute()

  return json({
    goal: {
      id,
      site_id: String(siteId),
      name,
      type,
      pattern,
      match_type: matchType,
      value,
      currency,
      default_amount_minor: defaultAmountMinor,
      default_amount: defaultAmountMinor == null || !currency ? null : formatMinor(defaultAmountMinor, currency),
      is_active: true,
    },
  }, 201)
})

handlers.delete('/api/sites/{siteId}/goals/{goalId}', async (request) => {
  const siteId = request.params.siteId
  const goalId = request.params.goalId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  // Delete the goal's conversions first — conversions.goal_id FKs to goals.id, so
  // dropping the goal while conversions reference it would fail the constraint.
  await pgq(`DELETE FROM conversions WHERE site_id = ? AND goal_id = ?`, [String(siteId), String(goalId)]).catch(() => {})
  await pgq(`DELETE FROM goals WHERE site_id = ? AND id = ?`, [String(siteId), String(goalId)])
  return json({ ok: true })
})

// ---------------------------------------------------------------------------
// Alerts (#24)
// ---------------------------------------------------------------------------
// Every endpoint here is ADMIN, including the list — unlike goals or members,
// where reading is a viewer right. An alert's `channels` holds delivery secrets:
// a Slack incoming-webhook URL is a bearer credential, and anyone holding one can
// post into that channel as the app forever. A viewer is someone trusted to read
// a site's numbers, which is not the same as being trusted with the owner's Slack.
//
// Evaluation lives in app/Analytics/alerts.ts and delivery in app/Alerts/. These
// endpoints only validate and store.

/** Bound the hourly job's work: each alert costs 1 + baseline_days queries a run. */
const ALERT_LIMIT_PER_SITE = 20

const ALERT_BOUNDS = {
  window_minutes: { min: 5, max: 1440, fallback: 60 },
  baseline_days: { min: 1, max: 30, fallback: 7 },
  min_volume: { min: 0, max: 1_000_000, fallback: 20 },
  cooldown_minutes: { min: 0, max: 43_200, fallback: 1440 },
} as const

function boundedInt(value: unknown, bound: { min: number, max: number, fallback: number }): number | null {
  if (value == null || value === '')
    return bound.fallback
  const n = Number(value)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < bound.min || n > bound.max)
    return null
  return n
}

/**
 * Validate a channel list, resolving each webhook URL.
 *
 * URLs are checked here so a typo is refused while the person is looking at the
 * form, but this is not the check that protects the server — `postJson` runs the
 * same guard immediately before every request, because DNS can change after a URL
 * is stored. See app/Alerts/url-safety.ts.
 */
async function validateChannels(raw: unknown): Promise<{ error: string } | { channels: AlertChannel[] }> {
  if (!Array.isArray(raw) || raw.length === 0)
    return { error: 'at least one channel is required' }
  if (raw.length > 10)
    return { error: 'a maximum of 10 channels is allowed' }

  const channels: AlertChannel[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object')
      return { error: 'each channel must be an object' }
    const { type, to, url } = entry as Record<string, unknown>

    if (type === 'email') {
      const address = typeof to === 'string' ? to.trim() : ''
      if (!address.includes('@'))
        return { error: 'email channels need a `to` address' }
      channels.push({ type: 'email', to: address.slice(0, 255) })
      continue
    }

    if (type === 'slack' || type === 'webhook') {
      const target = typeof url === 'string' ? url.trim() : ''
      if (!target)
        return { error: `${type} channels need a \`url\`` }
      const verdict = await checkWebhookUrl(target)
      if (!verdict.ok)
        return { error: verdict.reason || 'that webhook URL was refused' }
      channels.push({ type, url: target.slice(0, 2048) })
      continue
    }

    return { error: 'channel type must be email, slack, or webhook' }
  }
  return { channels }
}

/** Shape one row for the API, parsing `channels` so clients do not double-decode. */
function alertOut(row: Row): Record<string, unknown> {
  let channels: unknown = []
  try {
    channels = JSON.parse(text(row.channels) || '[]')
  }
  catch {
    channels = []
  }
  return {
    id: row.id,
    site_id: row.site_id,
    name: row.name,
    metric: row.metric,
    goal_id: row.goal_id ?? null,
    condition: row.condition,
    threshold: Number(row.threshold),
    window_minutes: Number(row.window_minutes),
    baseline_days: Number(row.baseline_days),
    min_volume: Number(row.min_volume),
    cooldown_minutes: Number(row.cooldown_minutes),
    is_active: !!row.is_active,
    last_fired_at: row.last_fired_at ?? null,
    created_at: row.created_at,
    channels,
  }
}

handlers.get('/api/sites/{siteId}/alerts', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  const rows = await pgq(
    `SELECT * FROM site_alerts WHERE site_id = ? ORDER BY created_at DESC`,
    [String(siteId)],
  )
  return json({ alerts: (rows ?? []).map(alertOut) })
})

handlers.post('/api/sites/{siteId}/alerts', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const body = request.jsonBody ?? {}
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 128) : ''
  const metric = body.metric
  const condition = body.condition
  const threshold = Number(body.threshold)

  if (!name)
    return json({ error: 'name is required' }, 400)
  if (!isAlertMetric(metric))
    return json({ error: `metric must be one of ${ALERT_METRICS.join(', ')}` }, 400)
  if (!isAlertCondition(condition))
    return json({ error: `condition must be one of ${ALERT_CONDITIONS.join(', ')}` }, 400)
  if (!Number.isFinite(threshold))
    return json({ error: 'threshold must be a finite number' }, 400)
  // A spike or drop threshold of zero or less fires on every run by definition —
  // "notify me when traffic changes by at least nothing".
  if (isRelative(condition) && threshold <= 0)
    return json({ error: 'a spike or drop threshold must be a positive percentage' }, 400)
  if (!isRelative(condition) && threshold < 0)
    return json({ error: 'threshold must not be negative' }, 400)

  const windowMinutes = boundedInt(body.window_minutes, ALERT_BOUNDS.window_minutes)
  if (windowMinutes === null)
    return json({ error: 'window_minutes must be between 5 and 1440' }, 400)
  const baselineDays = boundedInt(body.baseline_days, ALERT_BOUNDS.baseline_days)
  if (baselineDays === null)
    return json({ error: 'baseline_days must be between 1 and 30' }, 400)
  const minVolume = boundedInt(body.min_volume, ALERT_BOUNDS.min_volume)
  if (minVolume === null)
    return json({ error: 'min_volume must be a non-negative integer' }, 400)
  const cooldown = boundedInt(body.cooldown_minutes, ALERT_BOUNDS.cooldown_minutes)
  if (cooldown === null)
    return json({ error: 'cooldown_minutes must be between 0 and 43200' }, 400)

  // A goal id only means something for conversions, and it must belong to THIS
  // site — otherwise an admin on one site could point an alert at another site's
  // goal and read its conversion counts out of the notifications.
  let goalId: string | null = null
  if (metric === 'conversions' && body.goal_id) {
    goalId = String(body.goal_id)
    const owned = (await pgq(`SELECT 1 FROM goals WHERE id = ? AND site_id = ? LIMIT 1`, [goalId, String(siteId)]))?.[0]
    if (!owned)
      return json({ error: 'That goal does not belong to this site' }, 404)
  }

  const validated = await validateChannels(body.channels)
  if ('error' in validated)
    return json({ error: validated.error }, 400)

  const count = (await pgq(`SELECT COUNT(*) AS n FROM site_alerts WHERE site_id = ?`, [String(siteId)]))?.[0]?.n
  if (Number(count ?? 0) >= ALERT_LIMIT_PER_SITE)
    return json({ error: `alert limit reached (${ALERT_LIMIT_PER_SITE})` }, 409)

  const id = randomId()
  const now = new Date().toISOString()
  await pgq(
    `INSERT INTO site_alerts
       (id, site_id, name, metric, goal_id, condition, threshold, window_minutes, baseline_days, min_volume, cooldown_minutes, channels, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, String(siteId), name, metric, goalId, condition, threshold, windowMinutes, baselineDays, minVolume, cooldown, JSON.stringify(validated.channels), true, now],
  )

  const row = (await pgq(`SELECT * FROM site_alerts WHERE id = ?`, [id]))?.[0]
  return json({ alert: alertOut(row) }, 201)
})

handlers.patch('/api/sites/{siteId}/alerts/{alertId}', async (request) => {
  const siteId = request.params.siteId
  const alertId = request.params.alertId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  // Scoped by BOTH ids: an alert id from another site must not be reachable by an
  // admin who happens to hold one here.
  const existing = (await pgq(`SELECT * FROM site_alerts WHERE id = ? AND site_id = ? LIMIT 1`, [String(alertId), String(siteId)]))?.[0]
  if (!existing)
    return json({ error: 'Alert not found' }, 404)

  const body = request.jsonBody ?? {}
  const updates: Record<string, unknown> = {}

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 128) : ''
    if (!name)
      return json({ error: 'name cannot be empty' }, 400)
    updates.name = name
  }

  if (body.is_active !== undefined)
    updates.is_active = !!body.is_active

  if (body.condition !== undefined) {
    if (!isAlertCondition(body.condition))
      return json({ error: `condition must be one of ${ALERT_CONDITIONS.join(', ')}` }, 400)
    updates.condition = body.condition
  }

  if (body.threshold !== undefined || body.condition !== undefined) {
    const nextCondition = String(updates.condition ?? existing.condition)
    const nextThreshold = body.threshold !== undefined ? Number(body.threshold) : Number(existing.threshold)
    if (!Number.isFinite(nextThreshold) || !Number.isInteger(nextThreshold) || nextThreshold > 2_147_483_647)
      return json({ error: 'threshold must be a valid integer' }, 400)
    if (isAlertCondition(nextCondition) && isRelative(nextCondition) && nextThreshold <= 0)
      return json({ error: 'a spike or drop threshold must be a positive percentage' }, 400)
    if (isAlertCondition(nextCondition) && !isRelative(nextCondition) && nextThreshold < 0)
      return json({ error: 'threshold cannot be negative' }, 400)
    if (body.threshold !== undefined)
      updates.threshold = nextThreshold
  }

  if (body.metric !== undefined) {
    if (!isAlertMetric(body.metric))
      return json({ error: `metric must be one of ${ALERT_METRICS.join(', ')}` }, 400)
    updates.metric = body.metric
  }

  for (const key of ['window_minutes', 'baseline_days', 'min_volume', 'cooldown_minutes'] as const) {
    if (body[key] === undefined)
      continue
    const value = boundedInt(body[key], ALERT_BOUNDS[key])
    if (value === null)
      return json({ error: `${key} is out of range` }, 400)
    updates[key] = value
  }

  if (body.channels !== undefined) {
    const validated = await validateChannels(body.channels)
    if ('error' in validated)
      return json({ error: validated.error }, 400)
    updates.channels = JSON.stringify(validated.channels)
  }

  // Re-enabling or retuning an alert clears the quiet period. Otherwise an alert
  // switched off during an incident and back on afterwards stays silent for the
  // rest of its cooldown, which is precisely when it is wanted.
  if (updates.is_active === true || updates.channels !== undefined || updates.threshold !== undefined)
    updates.last_fired_at = null

  if (!Object.keys(updates).length)
    return json({ error: 'nothing to update' }, 400)

  updates.updated_at = new Date().toISOString()

  // Column names come from the fixed list above, never from the request body, so
  // this interpolation cannot be steered by a caller.
  const columns = Object.keys(updates)
  await pgq(
    `UPDATE site_alerts SET ${columns.map(c => `${c} = ?`).join(', ')} WHERE id = ? AND site_id = ?`,
    [...columns.map(c => updates[c]), String(alertId), String(siteId)],
  )

  const row = (await pgq(`SELECT * FROM site_alerts WHERE id = ?`, [String(alertId)]))?.[0]
  if (!row)
    return json({ error: 'Alert not found' }, 404)
  return json({ alert: alertOut(row) })
})

handlers.delete('/api/sites/{siteId}/alerts/{alertId}', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  await pgq(`DELETE FROM site_alerts WHERE id = ? AND site_id = ?`, [String(request.params.alertId), String(siteId)])
  return json({ ok: true })
})

// ---------------------------------------------------------------------------
// Funnels (#21)
// ---------------------------------------------------------------------------
// Reading is a VIEWER right, unlike alerts. A funnel definition is a list of goal
// ids and a name — it holds no delivery credential, and its results are the same
// aggregate numbers a viewer can already reach through the goals report. Writing
// is admin, matching goals.
//
// Results are counts and nothing else. See app/Analytics/funnels.ts: no identity
// leaves the query, so "aggregate only" is a property of the SQL rather than a
// rule someone has to remember.

/** Resolve step labels, and confirm every step is a goal on THIS site. */
async function funnelGoalNames(siteId: string, steps: string[]): Promise<Record<string, string>> {
  if (!steps.length)
    return {}
  const placeholders = steps.map(() => '?').join(', ')
  const rows = await pgq(
    `SELECT id, name FROM goals WHERE site_id = ? AND id IN (${placeholders})`,
    [String(siteId), ...steps],
  )
  const names: Record<string, string> = {}
  for (const row of (rows ?? []) as Array<{ id: string, name: string }>)
    names[String(row.id)] = String(row.name)
  return names
}

function funnelOut(row: Row): Record<string, unknown> {
  return {
    id: row.id,
    site_id: row.site_id,
    name: row.name,
    scope: row.scope,
    steps: parseSteps(text(row.steps)),
    created_at: row.created_at,
  }
}

handlers.get('/api/sites/{siteId}/funnels', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const rows = await pgq(`SELECT * FROM funnels WHERE site_id = ? ORDER BY created_at DESC`, [String(siteId)])
  return json({ funnels: (rows ?? []).map(funnelOut) })
})

handlers.post('/api/sites/{siteId}/funnels', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const body = request.jsonBody ?? {}
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 128) : ''
  const scope = body.scope ?? 'session'

  if (!name)
    return json({ error: 'name is required' }, 400)
  if (!isFunnelScope(scope))
    return json({ error: `scope must be one of ${FUNNEL_SCOPES.join(', ')}` }, 400)

  const validated = validateSteps(body.steps)
  if ('error' in validated)
    return json({ error: validated.error }, 400)

  // Every step must be a goal on THIS site. Without this an admin on one site
  // could name another site's goal and read its conversion counts out of the
  // funnel — the same cross-site leak the alerts endpoint closes for goal_id.
  const names = await funnelGoalNames(siteId, validated.steps)
  const missing = validated.steps.filter(id => !(id in names))
  if (missing.length)
    return json({ error: `these steps are not goals on this site: ${missing.join(', ')}` }, 404)

  const count = (await pgq(`SELECT COUNT(*) AS n FROM funnels WHERE site_id = ?`, [String(siteId)]))?.[0]?.n
  if (Number(count ?? 0) >= 20)
    return json({ error: 'funnel limit reached (20)' }, 409)

  const id = randomId()
  const now = new Date().toISOString()
  await pgq(
    `INSERT INTO funnels (id, site_id, name, steps, scope, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, String(siteId), name, JSON.stringify(validated.steps), scope, now],
  )
  const row = (await pgq(`SELECT * FROM funnels WHERE id = ?`, [id]))?.[0]
  return json({ funnel: funnelOut(row) }, 201)
})

handlers.patch('/api/sites/{siteId}/funnels/{funnelId}', async (request) => {
  const siteId = request.params.siteId
  const funnelId = request.params.funnelId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  // Scoped by both ids, so a funnel id from another site is not reachable.
  const existing = (await pgq(`SELECT * FROM funnels WHERE id = ? AND site_id = ? LIMIT 1`, [String(funnelId), String(siteId)]))?.[0]
  if (!existing)
    return json({ error: 'Funnel not found' }, 404)

  const body = request.jsonBody ?? {}
  const updates: Record<string, unknown> = {}

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 128) : ''
    if (!name)
      return json({ error: 'name cannot be empty' }, 400)
    updates.name = name
  }

  if (body.scope !== undefined) {
    if (!isFunnelScope(body.scope))
      return json({ error: `scope must be one of ${FUNNEL_SCOPES.join(', ')}` }, 400)
    updates.scope = body.scope
  }

  if (body.steps !== undefined) {
    const validated = validateSteps(body.steps)
    if ('error' in validated)
      return json({ error: validated.error }, 400)
    const names = await funnelGoalNames(siteId, validated.steps)
    const missing = validated.steps.filter(id => !(id in names))
    if (missing.length)
      return json({ error: `these steps are not goals on this site: ${missing.join(', ')}` }, 404)
    updates.steps = JSON.stringify(validated.steps)
  }

  if (!Object.keys(updates).length)
    return json({ error: 'nothing to update' }, 400)

  updates.updated_at = new Date().toISOString()

  // Column names come from the fixed set above, never the request body.
  const columns = Object.keys(updates)
  await pgq(
    `UPDATE funnels SET ${columns.map(c => `${c} = ?`).join(', ')} WHERE id = ? AND site_id = ?`,
    [...columns.map(c => updates[c]), String(funnelId), String(siteId)],
  )
  const row = (await pgq(`SELECT * FROM funnels WHERE id = ?`, [String(funnelId)]))?.[0]
  return json({ funnel: funnelOut(row) })
})

handlers.delete('/api/sites/{siteId}/funnels/{funnelId}', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  await pgq(`DELETE FROM funnels WHERE id = ? AND site_id = ?`, [String(request.params.funnelId), String(siteId)])
  return json({ ok: true })
})

handlers.get('/api/sites/{siteId}/funnels/{funnelId}/results', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied

  const row = (await pgq(`SELECT * FROM funnels WHERE id = ? AND site_id = ? LIMIT 1`, [String(request.params.funnelId), String(siteId)]))?.[0]
  if (!row)
    return json({ error: 'Funnel not found' }, 404)

  const steps = parseSteps(text(row.steps))
  if (steps.length < 2)
    return json({ error: 'This funnel no longer has enough steps' }, 409)

  const url = new URL(request.url)
  const to = url.searchParams.get('endDate') ? new Date(`${url.searchParams.get('endDate')}T23:59:59.999Z`) : new Date()
  const from = url.searchParams.get('startDate')
    ? new Date(`${url.searchParams.get('startDate')}T00:00:00.000Z`)
    : new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000)
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()))
    return json({ error: 'startDate and endDate must be YYYY-MM-DD' }, 400)

  // Same plan window as every other report (#50).
  const span = clampWindow({ from: from.toISOString(), to: to.toISOString() }, await siteRetentionFloor(String(siteId)))
  const names = await funnelGoalNames(siteId, steps)
  const result = await computeFunnel(String(siteId), steps, row.scope === 'day' ? 'day' : 'session', new Date(span.from), new Date(span.to), names)

  return json({ funnel: funnelOut(row), result })
})

// ---------------------------------------------------------------------------
// First-party CNAME proxying (#27)
// ---------------------------------------------------------------------------
// A customer points stats.their-site.com at us and the tracker loads from there,
// so a content blocker sees a subdomain of the site being visited rather than a
// known analytics vendor.
//
// The client half already worked: public/script.js derives its collect origin
// from its own script src, so the same asset beacons back to whichever host
// served it. What is added here is the server knowing which hostnames it has
// agreed to answer for, and proof the customer controls them.
//
// Verification is not optional. The deployment issues a TLS certificate per
// accepted domain, so an unverified field is a way to make this service request
// certificates for domains it has no relationship with — and without it one
// customer could claim a hostname belonging to someone else.
//
// TLS termination and edge routing for the customer's hostname are DEPLOYMENT
// work and are not done here. This decides whether a domain is claimable and
// whether DNS agrees; acting on that is the platform's job.

/** The host a customer points their CNAME at. */
function cnameTarget(): string {
  const configured = process.env.ANALYTICSHQ_CNAME_TARGET
  if (configured && configured.trim())
    return configured.trim().toLowerCase()
  try {
    return new URL(config.app?.url || 'https://analyticshq.org').hostname.toLowerCase()
  }
  catch {
    return 'analyticshq.org'
  }
}

handlers.get('/api/sites/{siteId}/domain', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied

  const row = (await pgq(`SELECT custom_domain, custom_domain_verified_at FROM sites WHERE id = ? LIMIT 1`, [String(siteId)]))?.[0]
  const appUrl = config.app?.url || 'https://analyticshq.org'

  return json({
    domain: row?.custom_domain ?? null,
    verified: !!row?.custom_domain_verified_at,
    verified_at: row?.custom_domain_verified_at ?? null,
    cname_target: cnameTarget(),
    snippet: snippetFor(String(siteId), appUrl, text(row?.custom_domain), text(row?.custom_domain_verified_at)),
  })
})

handlers.post('/api/sites/{siteId}/domain', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const shape = checkDomainShape(request.jsonBody?.domain, cnameTarget())
  if (!shape.ok || !shape.domain)
    return json({ error: shape.reason ?? 'That is not a valid hostname.' }, 400)

  // Claimed by another site is a 409 rather than a silent overwrite: two sites on
  // one hostname would interleave their data with no way to separate it after.
  const taken = (await pgq(`SELECT id FROM sites WHERE custom_domain = ? AND id <> ? LIMIT 1`, [shape.domain, String(siteId)]))?.[0]
  if (taken)
    return json({ error: 'That hostname is already in use by another site.' }, 409)

  // Stored unverified. Re-declaring an already-verified domain resets that, so a
  // domain cannot stay marked verified after being pointed somewhere else.
  await pgq(
    `UPDATE sites SET custom_domain = ?, custom_domain_verified_at = NULL WHERE id = ?`,
    [shape.domain, String(siteId)],
  )

  return json({
    domain: shape.domain,
    verified: false,
    cname_target: cnameTarget(),
    instructions: `Create a CNAME record for ${shape.domain} pointing to ${cnameTarget()}, then verify.`,
  }, 201)
})

handlers.post('/api/sites/{siteId}/domain/verify', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const row = (await pgq(`SELECT custom_domain FROM sites WHERE id = ? LIMIT 1`, [String(siteId)]))?.[0]
  const domain = row?.custom_domain
  if (!domain)
    return json({ error: 'No custom domain has been declared for this site.' }, 404)

  const verdict = await verifyDomainDns(String(domain), cnameTarget())
  if (!verdict.ok) {
    // Left declared but unverified, so the customer can fix DNS and retry without
    // retyping — and so nothing starts trusting it in the meantime.
    return json({ domain, verified: false, error: verdict.reason }, 422)
  }

  const now = new Date().toISOString()
  await pgq(`UPDATE sites SET custom_domain_verified_at = ? WHERE id = ?`, [now, String(siteId)])

  const appUrl = config.app?.url || 'https://analyticshq.org'
  return json({
    domain,
    verified: true,
    verified_at: now,
    snippet: snippetFor(String(siteId), appUrl, String(domain), now),
    note: 'DNS is correct. Serving over this hostname also requires a TLS certificate for it, which is provisioned by the deployment.',
  })
})

handlers.delete('/api/sites/{siteId}/domain', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  await pgq(`UPDATE sites SET custom_domain = NULL, custom_domain_verified_at = NULL WHERE id = ?`, [String(siteId)])
  return json({ ok: true })
})

// ---------------------------------------------------------------------------
// Embeddable public widgets (#26)
// ---------------------------------------------------------------------------
// A badge or sparkline served to an <img>/<iframe> on somebody else's page, so
// these are the only routes here without `.middleware('auth')` besides /collect.
//
// TWO DECISIONS THAT ARE THE WHOLE SECURITY OF THIS FEATURE
//
// 1. The widget token is NOT the dashboard share token. A badge lives in an
//    <img src> in public page source, so its token is public by construction.
//    Reusing `share_token` would mean that embedding a visitor count silently
//    publishes the entire dashboard — every path, referrer and country — to
//    anyone who views source. They are minted, rotated and revoked separately,
//    and holding one grants nothing about the other.
//
// 2. A widget exposes TOTALS AND A DAILY SERIES, and no dimensions. Top paths on
//    a public endpoint leak internal and unreleased URLs: /admin/project-titan,
//    /blog/the-post-we-have-not-announced. There is no filter parameter either,
//    which is also what keeps a public surface clear of the re-identification
//    problem that segmenting an aggregate down to one person would create.
//
// Both are enforced below and asserted in tests/unit/widgets.test.ts.

/** Compare two secrets without leaking their contents through timing. */
function tokensMatch(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b)
    return false
  // Hashed first so the buffers are always the same length — timingSafeEqual
  // throws on a length mismatch, and catching that would itself be a length
  // oracle.
  const left = createHash('sha256').update(a).digest()
  const right = createHash('sha256').update(b).digest()
  return timingSafeEqual(left, right)
}

/** Resolve a widget request, or the reason it was refused. */
async function widgetSite(request: HandlerRequest): Promise<{ siteId: string, settings: Record<string, unknown> } | null> {
  const params = (request.params ?? {}) as { siteId?: string }
  const siteId = String(params.siteId ?? '')
  const token = request.query?.token
  if (!siteId || typeof token !== 'string')
    return null
  const settings = await readSiteSettings(siteId)
  if (!tokensMatch(settings.widget_token, token))
    return null
  return { siteId, settings }
}

/** Public widget responses are cacheable — a badge on a busy page is hammered. */
const WIDGET_CACHE = 'public, max-age=300, s-maxage=300'

/** Days a widget may look back. Bounded so a public endpoint cannot ask for everything. */
function widgetWindow(request: HandlerRequest): { from: string, to: string, days: number } {
  const raw = Number(request.query?.days ?? 30)
  const days = Number.isFinite(raw) ? Math.min(365, Math.max(1, Math.trunc(raw))) : 30
  const to = new Date()
  const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000)
  return { from: from.toISOString(), to: to.toISOString(), days }
}

handlers.post('/api/sites/{siteId}/widget', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  // Rotate on every POST, like the share token: a fresh value invalidates every
  // badge already embedded, which is the only way to withdraw one.
  const token = createHash('sha256').update(`${siteId}|${randomId()}|widget`).digest('hex').slice(0, 32)
  const settings = await readSiteSettings(siteId)
  settings.widget_token = token
  await pgq(`UPDATE sites SET settings = ? WHERE id = ?`, [JSON.stringify(settings), String(siteId)])
  const base = config.app?.url || ''
  return json({
    token,
    badge: `${base}/public/${encodeURIComponent(String(siteId))}/badge.svg?token=${token}`,
    summary: `${base}/api/public/${encodeURIComponent(String(siteId))}/summary?token=${token}`,
    embed: `<img src="${base}/public/${encodeURIComponent(String(siteId))}/badge.svg?token=${token}" alt="visitors" />`,
  })
})

handlers.delete('/api/sites/{siteId}/widget', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  const settings = await readSiteSettings(siteId)
  delete settings.widget_token
  await pgq(`UPDATE sites SET settings = ? WHERE id = ?`, [JSON.stringify(settings), String(siteId)])
  return json({ ok: true })
})

/**
 * Totals and a daily series for one site. Public, token-gated.
 *
 * Deliberately no dimensions and no filters — see the section header.
 */

const WIDGET_CACHE_TTL_MS = 5 * 60_000
const WIDGET_CACHE_MAX = 2_000
const widgetBodyCache = new Map<string, { body: string, expiresAt: number }>()

async function cachedWidgetBody(key: string, compute: () => Promise<string>): Promise<string> {
  if (process.env.APP_ENV !== 'production')
    return compute()
  const now = Date.now()
  const hit = widgetBodyCache.get(key)
  if (hit && now < hit.expiresAt)
    return hit.body
  const body = await compute()
  if (widgetBodyCache.size >= WIDGET_CACHE_MAX && !widgetBodyCache.has(key)) {
    const oldest = widgetBodyCache.keys().next().value
    if (oldest !== undefined)
      widgetBodyCache.delete(oldest)
  }
  widgetBodyCache.set(key, { body, expiresAt: now + WIDGET_CACHE_TTL_MS })
  return body
}

handlers.get('/api/public/{siteId}/summary', async (request) => {
  const site = await widgetSite(request)
  // One answer for "no such site", "no widget token" and "wrong token". A public
  // endpoint that distinguishes them turns a site id — which is public — into a
  // way to enumerate which sites have widgets enabled.
  if (!site)
    return json({ error: 'Not found' }, 404)

  const { from, to, days } = await siteWidgetWindow(request, site.siteId)
  const payload = await cachedWidgetBody(`summary:${site.siteId}:${days}`, async () => {
    const [totalsRes, series] = await Promise.all([
      pgq(
        `SELECT COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
         FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?`,
        [site.siteId, from, to],
      ),
      pgq(
        `SELECT LEFT(timestamp, 10) AS day, COUNT(DISTINCT visitor_id) AS visitors
         FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?
         GROUP BY LEFT(timestamp, 10) ORDER BY day ASC`,
        [site.siteId, from, to],
      ),
    ])
    const totals = totalsRes?.[0]
    return JSON.stringify({
      days,
      visitors: Number(totals?.visitors ?? 0),
      views: Number(totals?.views ?? 0),
      series: (series ?? []).map((r: Row) => ({ day: r.day, visitors: Number(r.visitors ?? 0) })),
    })
  })

  return new Response(payload, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': WIDGET_CACHE, ...CORS },
  })
})

/** The badge itself. Served as an image, so no CORS dance and no script. */
handlers.get('/public/{siteId}/badge.svg', async (request) => {
  const site = await widgetSite(request)
  if (!site) {
    // An SVG, not a 404 page: this is loaded by <img>, and a broken image tells
    // whoever embedded it nothing. A badge that says so is debuggable.
    return new Response(renderBadge({ label: 'visitors', value: 'n/a', color: '#8b8b8b' }), {
      status: 404,
      headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', ...CORS },
    })
  }

  const { from, to, days } = await siteWidgetWindow(request, site.siteId)
  const metric = request.query?.metric === 'views' ? 'views' : 'visitors'
  const label = sanitizeLabel(request.query?.label, metric)
  const rawColor = typeof request.query?.color === 'string' ? request.query.color.trim() : ''
  const color = /^#?[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(rawColor)
    ? (rawColor.startsWith('#') ? rawColor.toLowerCase() : `#${rawColor.toLowerCase()}`)
    : ''

  // Cache raw counts per (site, days) so arbitrary label/color query params
  // cannot evict or bust the widget cache for other tenants.
  const countsJson = await cachedWidgetBody(`widget-counts:${site.siteId}:${days}`, async () => {
    const row = (await pgq(
      `SELECT COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
       FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?`,
      [site.siteId, from, to],
    ))?.[0]
    return JSON.stringify({ views: Number(row?.views ?? 0), visitors: Number(row?.visitors ?? 0) })
  })
  const counts = JSON.parse(countsJson) as { views: number, visitors: number }
  const svg = renderBadge({
    label,
    value: formatCount(counts[metric] ?? 0),
    color: color || undefined,
  })

  return new Response(svg, {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': WIDGET_CACHE, ...CORS },
  })
})

/** A standalone sparkline, for embedding next to the badge. */
handlers.get('/public/{siteId}/sparkline.svg', async (request) => {
  const site = await widgetSite(request)
  if (!site) {
    return new Response(renderSparkline([]), {
      status: 404,
      headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', ...CORS },
    })
  }

  const { from, to, days } = await siteWidgetWindow(request, site.siteId)
  const svg = await cachedWidgetBody(`sparkline:${site.siteId}:${days}`, async () => {
    const rows = await pgq(
      `SELECT LEFT(timestamp, 10) AS day, COUNT(DISTINCT visitor_id) AS visitors
       FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?
       GROUP BY LEFT(timestamp, 10) ORDER BY day ASC`,
      [site.siteId, from, to],
    )
    return renderSparkline((rows ?? []).map((r: Row) => Number(r.visitors ?? 0)))
  })

  return new Response(svg, {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': WIDGET_CACHE, ...CORS },
  })
})

// ---------------------------------------------------------------------------
// Revenue (#22)
// ---------------------------------------------------------------------------
// Totals are reported PER CURRENCY and never summed across them. Adding dollars
// to euros needs an exchange rate, and picking one to produce a single headline
// number would be inventing the figure — at whatever rate happened to apply on
// whatever day, silently, in a number the customer would reconcile against their
// own books. A site selling in one currency sees one row, which is the common
// case and reads no worse for being a list.
//
// Amounts are whole minor units (cents, yen) throughout. `amount` is the decimal
// rendering, as a STRING, because handing back 19.99 as a float reintroduces the
// representation problem the integer storage exists to avoid.

handlers.get('/api/sites/{siteId}/revenue', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)

  // NULL currency rows are excluded rather than bucketed: a conversion with an
  // amount but no currency is a number nobody can interpret, and showing it under
  // a blank heading invites it to be read as the site's default.
  const byCurrency = await pgq(
    `SELECT currency, SUM(amount_minor) AS amount_minor, COUNT(*) AS conversions
     FROM conversions
     WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?
       AND amount_minor IS NOT NULL AND currency IS NOT NULL
     GROUP BY currency ORDER BY SUM(amount_minor) DESC`,
    [String(siteId), from, to],
  )

  const byGoal = await pgq(
    `SELECT c.goal_id, g.name, c.currency, SUM(c.amount_minor) AS amount_minor, COUNT(*) AS conversions
     FROM conversions c LEFT JOIN goals g ON g.id = c.goal_id
     WHERE c.site_id = ? AND c.timestamp >= ? AND c.timestamp <= ?
       AND c.amount_minor IS NOT NULL AND c.currency IS NOT NULL
     GROUP BY c.goal_id, g.name, c.currency ORDER BY SUM(c.amount_minor) DESC LIMIT 50`,
    [String(siteId), from, to],
  )

  const shape = (row: Row) => ({
    currency: String(row.currency),
    amountMinor: Number(row.amount_minor ?? 0),
    amount: formatMinor(Number(row.amount_minor ?? 0), String(row.currency)),
    conversions: Number(row.conversions ?? 0),
  })

  return json({
    range: { from, to },
    currencies: (byCurrency ?? []).map(shape),
    goals: (byGoal ?? []).map((row: Row) => ({
      goal_id: row.goal_id,
      name: row.name ?? '(deleted goal)',
      ...shape(row),
    })),
  })
})

// ---------------------------------------------------------------------------
// Core Web Vitals (#41)
// ---------------------------------------------------------------------------
// p75 per metric, which is the convention every other tool reports and the one
// Search Console grades against — so our number and Google's answer the same
// question rather than inviting the owner to reconcile two.
//
// NOT FILTERABLE BY THE DASHBOARD'S FILTER BAR, and the response says so rather
// than pretending. web_vitals stores the metric, the path, the timestamp and (as
// of #43) the device class; it carries no country and no browser, so most of the
// filter bar has nothing to narrow. Silently returning unfiltered vitals under
// an active filter would be the worst option available — the numbers would look
// filtered and be read as filtered — so `filterable: false` travels with every
// response and the dashboard panel says it out loud.
//
// The device split (#43) is a BREAKDOWN, not a filter, and that is a deliberate
// difference. Honouring `device=mobile` from the filter bar while ignoring
// `country` and `browser` would produce a panel that is filtered along one
// dimension and not the others — strictly worse than uniformly unfiltered,
// because nothing on screen could tell you which. Showing all three side by side
// also answers the actual question better: "is my site slow on mobile" is asked
// against desktop, and a filter would hide the thing being compared to.
//
// An API caller can still scope a report with `?device=`, which narrows the
// headline metrics and the per-path table and is echoed back in the response.
// The `devices` breakdown is never scoped by it — it is the comparison.
//
// THERE IS NO WebVital MODEL, deliberately — as with segments, funnels and
// alerts, which are all hand-written SQL. A model here is actively harmful: the
// generator maps `schema.number()` to `integer`, and an integer `value` floors
// CLS (a ratio of 0.05–0.25) to 0. That is precisely the bug the float column
// exists to prevent, and it would arrive silently on any database built from the
// generated migration rather than the one in database/migrations.

// The floor is per site (app/Analytics/segment-floor.ts), so each route reads
// it for the site it serves rather than sharing one install-wide constant.

handlers.get('/api/sites/{siteId}/vitals', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const vitalsFloor = await minSegmentSizeFor(String(siteId))

  // Optional scope. Only a real device class is honoured — an unrecognised
  // `?device=` is ignored rather than matched literally, which would return an
  // empty report that reads as "your phone users have no measurements" instead
  // of "you asked for a device that does not exist".
  const device = isVitalDevice(request.query?.device) ? String(request.query.device) : null
  const scope = device ? ' AND device_type = ?' : ''
  const scopeParam = device ? [device] : []

  // percentile_disc is nearest-rank: it returns a value some visitor actually
  // measured, matching app/Analytics/vitals.ts:percentile and CrUX. percentile_cont
  // would interpolate and report a duration nobody experienced.
  const totals = await pgq(
    `SELECT metric, percentile_disc(0.75) WITHIN GROUP (ORDER BY value) AS p75, COUNT(*) AS samples
     FROM web_vitals
     WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?${scope}
     GROUP BY metric`,
    [String(siteId), from, to, ...scopeParam],
  )

  // The device split (#43). Deliberately NOT scoped by `device` above — this is
  // the comparison the scope is chosen from, and narrowing it would leave the
  // caller holding one number with nothing to read it against.
  //
  // NULL device_type is grouped rather than dropped: those are rows written
  // before migration 48, and dropping them would make the split fail to sum to
  // the site-wide totals with no visible reason why. Postgres groups NULLs
  // together, and `normalizeVitalDevice` inside buildDeviceReport is what turns
  // that group into the `unknown` bucket — no COALESCE here, so the rule for what
  // counts as unknown lives in one tested place instead of in the SQL as well.
  const byDevice = await pgq(
    `SELECT device_type AS device, metric,
            percentile_disc(0.75) WITHIN GROUP (ORDER BY value) AS p75, COUNT(*) AS samples
     FROM web_vitals
     WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?
     GROUP BY 1, 2`,
    [String(siteId), from, to],
  )

  // Per-path, for the "which page regressed" question. One metric at a time
  // because a table of five percentiles per path is unreadable, and LCP is the
  // one most likely to be page-specific.
  const pathMetric = isVitalMetric(request.query?.metric) ? String(request.query.metric) : 'LCP'
  const byPath = await pgq(
    `SELECT path, percentile_disc(0.75) WITHIN GROUP (ORDER BY value) AS p75, COUNT(*) AS samples
     FROM web_vitals
     WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND metric = ?${scope}
     GROUP BY path
     HAVING COUNT(*) >= ?
     ORDER BY COUNT(*) DESC LIMIT 20`,
    // The floor is applied in SQL here rather than after the fact: a path under
    // it must not occupy one of the 20 slots, or a busy site's report could come
    // back full of rows that are all withheld.
    [String(siteId), from, to, pathMetric, ...scopeParam, Math.max(1, vitalsFloor)],
  )

  return json({
    range: { from, to },
    metrics: buildReport(totals.map(toVitalAggregate), vitalsFloor),
    thresholds: VITAL_THRESHOLDS,
    // Echoed so a caller that mistyped `?device=` can see it was not applied,
    // rather than reading a site-wide number as a mobile one.
    device,
    devices: buildDeviceReport(byDevice.map(r => ({ ...toVitalAggregate(r), device: text(r.device) })), vitalsFloor),
    pages: {
      metric: pathMetric,
      rows: (byPath ?? []).map((row: Row) => ({
        path: String(row.path),
        value: Number(row.p75),
        samples: Number(row.samples ?? 0),
      })),
    },
    // Stated, not implied. See the note above this route.
    filterable: false,
    minimum: vitalsFloor,
  })
})

handlers.get('/api/sites/{siteId}/vitals-trends', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const metric = isVitalMetric(request.query?.metric) ? String(request.query.metric) : 'LCP'
  const vitalsFloor = await minSegmentSizeFor(String(siteId))
  // Same scope rule as the report above, and the natural next click after the
  // breakdown shows mobile is the slow one: "has mobile always been this slow,
  // or did it regress?" Unrecognised values are ignored, not matched literally.
  const device = isVitalDevice(request.query?.device) ? String(request.query.device) : null

  // Timestamps are ISO-8601 varchars, so the first 10 chars are the UTC date —
  // the same SUBSTRING grouping the other daily reports in this file use, rather
  // than a cast that would forfeit the index.
  const rows = await pgq(
    `SELECT SUBSTRING(timestamp FROM 1 FOR 10) AS day,
            percentile_disc(0.75) WITHIN GROUP (ORDER BY value) AS p75,
            COUNT(*) AS samples
     FROM web_vitals
     WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND metric = ?${device ? ' AND device_type = ?' : ''}
     GROUP BY 1 ORDER BY 1`,
    device ? [String(siteId), from, to, metric, device] : [String(siteId), from, to, metric],
  )

  // A day under the floor is dropped from the series rather than plotted as a
  // gap-filled zero: a chart that dips to 0 reads as "the site got fast", which
  // is the opposite of "we do not know".
  const days = (rows ?? [])
    .filter((row: Row) => vitalsFloor <= 0 || Number(row.samples ?? 0) >= vitalsFloor)
    .map((row: Row) => ({
    day: String(row.day),
    value: Number(row.p75),
    samples: Number(row.samples ?? 0),
  }))

  return json({
    range: { from, to },
    metric,
    device,
    threshold: VITAL_THRESHOLDS[metric as keyof typeof VITAL_THRESHOLDS],
    days,
    filterable: false,
    minimum: vitalsFloor,
  })
})

// ---------------------------------------------------------------------------
// Google Analytics (GA4) import, straight from the Data API
// ---------------------------------------------------------------------------
// The site has been promising "1 click ... without a spreadsheet or a migration
// project" while the only importer was a CLI that reads a CSV a human exported.
// This is the path that makes that true.
//
// THE KEY IS NEVER PERSISTED. It arrives in the request body, is used for one
// token exchange, and goes out of scope. It is not written to the database, not
// logged, and not echoed in an error — `redactKey` scrubs Google's own error
// bodies, which can quote parts of a malformed assertion back at us. If a future
// change wants to "remember the connection", that is a stored Google credential
// and needs its own decision, not a quiet addition here.
//
// ONE RANGE PER REQUEST, and the caller iterates.
//
// There is no queue worker running (app/Scheduler.ts drives jobs on a cron; the
// worker in config/cloud.ts is commented out), so a background job would be
// enqueued and never picked up — worse than synchronous, because it would look
// like it worked. So the request does the work, and the range is bounded so the
// work fits in a request. The dashboard walks the range a year at a time and
// shows progress, which is where the "one click" actually lives.
//
// The cap is REPORTED, never silent: a partial import that claims success shows
// up later as a traffic drop that never happened, and nobody would think to
// blame the importer.

/** Page views one request will synthesize before it stops and says so. */
const GA4_MAX_ROWS_PER_REQUEST = 50_000

handlers.post('/api/sites/{siteId}/import/ga4', async (request) => {
  const siteId = request.params.siteId
  // Owner, not admin: this writes history into the site's own tables, and
  // `replace` deletes a previous import.
  const denied = await requireSiteOwner(request, siteId)
  if (denied)
    return denied

  const body = request.jsonBody ?? {}
  const parsed = parseServiceAccountKey(typeof body.key === 'string' ? body.key : '')
  if ('error' in parsed)
    return json({ error: parsed.error }, 400)
  if (!normalizePropertyId(String(body.property ?? '')))
    return json({ error: 'The property id must be the numeric GA4 id (the digits in "properties/123456789").' }, 400)

  const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  if (body.from !== undefined && !isDate(body.from))
    return json({ error: 'from must be YYYY-MM-DD.' }, 400)
  if (body.to !== undefined && !isDate(body.to))
    return json({ error: 'to must be YYYY-MM-DD.' }, 400)

  let history: Awaited<ReturnType<typeof fetchGa4History>>
  try {
    history = await fetchGa4History({
      propertyId: String(body.property),
      key: parsed.key,
      startDate: body.from as string | undefined,
      endDate: body.to as string | undefined,
    })
  }
  catch (err) {
    // Already redacted in ga4.ts. 502 rather than 500: the failure is Google's
    // answer (a bad key, no access to the property), not ours, and the message
    // is the actionable part.
    return json({ error: (err as Error).message }, 502)
  }

  if (body.replace === true) {
    await pgq(`DELETE FROM page_views WHERE site_id = ? AND id LIKE ?`, [String(siteId), `${GA_PAGE_VIEW_PREFIX}%`]).catch(() => {})
    await pgq(`DELETE FROM sessions WHERE site_id = ? AND id LIKE ?`, [String(siteId), `${GA_SESSION_PREFIX}%`]).catch(() => {})
  }

  const now = new Date()
  let pageViews = 0
  let sessions = 0
  let capped = false
  let sessBuf: Record<string, unknown>[] = []
  let pvBuf: Record<string, unknown>[] = []

  const IMPORT_CHUNK = 1000
  const flush = async (): Promise<void> => {
    // Chunk to <= 1000 rows so 21-column page_views inserts stay well below
    // PostgreSQL's 65,535 bind-parameter ceiling. Sessions first for FK order.
    for (let i = 0; i < sessBuf.length; i += IMPORT_CHUNK) {
      const s = buildInsert('sessions', sessBuf.slice(i, i + IMPORT_CHUNK))
      if (s)
        await db.unsafe(s.sql, s.params)
    }
    for (let i = 0; i < pvBuf.length; i += IMPORT_CHUNK) {
      const p = buildInsert('page_views', pvBuf.slice(i, i + IMPORT_CHUNK))
      if (p)
        await db.unsafe(p.sql, p.params)
    }
    sessBuf = []
    pvBuf = []
  }

  for (const record of history.records) {
    if (pageViews >= GA4_MAX_ROWS_PER_REQUEST) {
      capped = true
      break
    }
    const rows = synthesizeRecord(String(siteId), record, now)
    for (const sRow of rows.sessions)
      sessBuf.push(sRow)
    for (const pRow of rows.pageViews)
      pvBuf.push(pRow)
    sessions += rows.sessions.length
    pageViews += rows.pageViews.length
    if (pvBuf.length >= IMPORT_CHUNK)
      await flush()
  }
  await flush()

  // Every way this import can be incomplete, named. The dashboard shows these
  // verbatim rather than reducing them to a success tick.
  const warnings = importWarnings({
    capped,
    truncated: history.truncated,
    other: history.other,
    maxRows: GA4_MAX_ROWS_PER_REQUEST,
  })

  return json({
    ok: true,
    imported: { pageViews, sessions, records: history.records.length },
    googleRows: history.rowCount,
    skipped: history.skipped,
    warnings,
  })
})

// ---------------------------------------------------------------------------
// Fathom import (CSV upload)
// ---------------------------------------------------------------------------
// The migration path off Fathom, and the one import a customer can do without
// holding a credential for anything. Fathom's dashboard download is a zip of
// about eighteen CSVs, and it is posted as base64 in the JSON body and unzipped
// here, which is why there is no multipart handling despite this being a file
// upload. The zip is held for the length of the request, and neither it nor the
// CSVs inside it are written anywhere but into the synthesized rows.
//
// PAID, unlike the GA4 and Search Console imports above. Those two ask Google
// for the data with a credential the customer already has; this one is the whole
// migration in a single upload.
//
// TWO SHAPES OF REQUEST, one handler. `dryRun` reads the export, reports what it
// found, and writes nothing - the only guard against importing one site's
// history into another, because nothing in the eighteen files names the site.
// The real run does the same reading and then writes.
//
// DATE WINDOWING rather than a partial write. An export covers one fixed range,
// so an import that stopped halfway could not be finished by re-exporting a
// shorter one: a shorter export has different breakdown totals, so the synthesis
// lands on a different split and mints different ids, and the second attempt
// would stack on the first instead of colliding with it. `fromDay`/`toDay`
// filter the SAME export instead, and because the synthesis is deterministic the
// windows compose into exactly the import the whole file would have produced.

handlers.post('/api/sites/{siteId}/import/fathom', async (request) => {
  const siteId = request.params.siteId
  // Owner, not admin: this writes history into the site's own tables, and
  // `replace` deletes a previous import. Role first, plan second, so an
  // outsider learns nothing about the owner's billing.
  const denied = await requireSiteOwner(request, siteId)
  if (denied)
    return denied

  const blocked = await requirePlanIncludes(
    String(siteId),
    'csvImport',
    featureUnavailableMessage('Importing from a CSV file', 'bring your existing history into this site'),
  )
  if (blocked)
    return blocked

  const body = request.jsonBody ?? {}

  // TWO UPLOAD SHAPES, and `names` is what makes them one handler from here on:
  // every filename the upload carried, whether or not its text came with it.
  //
  // `zip` is what the dashboard sends - Fathom's own download, base64 in the
  // same JSON body, unzipped on this side because a browser can inflate a
  // deflate stream but cannot read the zip container around it. `files`, the
  // filename-to-CSV-text object, is still accepted: it is what the CLI importer
  // and anyone who unzipped the export themselves send, and the zip path
  // reduces to exactly it after one call.
  let files: Map<string, string>
  let names: string[]

  if (typeof body.zip === 'string') {
    // Reject oversized base64 zip strings before decoding into a giant Buffer.
    if (body.zip.length > Math.ceil(FATHOM_MAX_UPLOAD_BYTES * 1.4))
      return json({ error: 'Upload exceeds size limit' }, 413)
    const unzipped = readFathomZip(new Uint8Array(Buffer.from(body.zip, 'base64')))
    if ('error' in unzipped)
      return json({ error: unzipped.error }, unzipped.tooLarge ? 413 : 400)
    files = unzipped.files
    names = unzipped.names
  }
  else {
    const raw = body.files
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return json({ error: 'Send the export as a "zip" of base64 zip bytes, or as a "files" object of filename to CSV text.' }, 400)

    const entries = Object.entries(raw as Record<string, unknown>).filter(([, v]) => typeof v === 'string')
    if (!entries.length)
      return json({ error: 'Send the export as a "zip" of base64 zip bytes, or as a "files" object of filename to CSV text.' }, 400)

    // byteLength, not String.length: a path or a page title outside ASCII costs
    // more bytes than characters, and the cap is about what crosses the wire.
    const bytes = entries.reduce((n, [, v]) => n + Buffer.byteLength(String(v), 'utf8'), 0)
    if (bytes > FATHOM_MAX_UPLOAD_BYTES) {
      return json({
        error: 'That export is larger than 5 MB of CSV, which is more than one request can take. In Fathom, choose a shorter date range, download again, and import the pieces one after another. Each import adds to the last.',
      }, 413)
    }

    files = new Map(entries.map(([k, v]) => [String(k), String(v)]))
    names = [...files.keys()].map(fathomBasename)
  }

  // Fathom has a second export route - Exports, then Custom Export - which is
  // queued, emailed, and shaped nothing like the dashboard zip. Saying so beats
  // "Summary.csv was not in the upload" for someone holding the wrong download.
  if (!names.includes('Summary.csv') && names.filter(n => n.startsWith('pageviews-')).length >= 2) {
    return json({
      error: 'These files come from Fathom\'s Custom Export, which we cannot read yet. Use the download button on the Fathom dashboard instead: it produces a zip with Summary.csv and Pages.csv in it.',
    }, 400)
  }

  // `names` as the second argument, so a zip still gets its "not imported yet"
  // warning: the referrers, entry/exit page, events and UTM files were in the
  // upload but were never inflated, so the map cannot show they were there.
  const read = readFathomExport(files, names)
  if ('error' in read)
    return json({ error: read.error }, 400)

  // A filtered export is a subset of the site that looks exactly like a whole
  // one, and imports as a quiet period that never happened. Confirmed, not
  // warned about afterwards.
  if (read.notes.filtersApplied > 0 && body.acceptFiltered !== true) {
    return json({
      error: 'This export was taken with filters applied in Fathom, so it holds part of your traffic and not all of it. Importing it will look like a quiet period on your dashboard. Clear the filters in Fathom and download again, or confirm that you want the filtered subset.',
    }, 400)
  }

  const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  if (body.fromDay !== undefined && !isDay(body.fromDay))
    return json({ error: 'fromDay must be YYYY-MM-DD.' }, 400)
  if (body.toDay !== undefined && !isDay(body.toDay))
    return json({ error: 'toDay must be YYYY-MM-DD.' }, 400)

  const all = fathomRecords(read.export)
  const records = all.filter(r =>
  (!isDay(body.fromDay) || r.date >= body.fromDay)
    && (!isDay(body.toDay) || r.date <= body.toDay))

  const estimate = estimateRows(read.export)
  const windowedPageViews = records.reduce((sum, r) => sum + Math.max(0, r.pageviews), 0)
  const effectivePageViews = isDay(body.fromDay) || isDay(body.toDay) ? windowedPageViews : estimate.pageViews
  if (effectivePageViews > FATHOM_MAX_ROWS_PER_REQUEST) {
    return json({
      error: `This export would create about ${effectivePageViews.toLocaleString()} page views, and one import can write ${FATHOM_MAX_ROWS_PER_REQUEST.toLocaleString()}. Nothing was imported. Import it a few days at a time instead.`,
      estimate,
      maxRows: FATHOM_MAX_ROWS_PER_REQUEST,
      range: { from: read.export.from, to: read.export.to },
    }, 413)
  }

  const warnings = fathomImportWarnings(read.notes)

  if (body.dryRun === true) {
    // Whether this site has been imported into before, so "Replace" is a choice
    // the customer makes knowing there is something to replace.
    const prior = await pgq(
      `SELECT 1 FROM page_views WHERE site_id = ? AND id LIKE ? LIMIT 1`,
      [String(siteId), `${FATHOM_PAGE_VIEW_PREFIX}%`],
    ).catch(() => []) as unknown[]

    return json({
      ok: true,
      dryRun: true,
      range: { from: read.export.from, to: read.export.to },
      preview: {
        // Which files were actually read. Named because a zip upload is opaque
        // to the person who sent it: they chose one file, not seven, so this is
        // the only place they can see that Countries.csv was in there.
        read: [...files.keys()].map(fathomBasename).sort(),
        paths: read.export.pages.size,
        people: read.notes.people,
        visitors: read.notes.reconciledVisitors,
        pageViews: estimate.pageViews,
        sessions: estimate.sessions,
        priorImport: (prior?.length ?? 0) > 0,
      },
      maxRows: FATHOM_MAX_ROWS_PER_REQUEST,
      warnings,
    })
  }

  // Only the Fathom prefixes. A previous GA import belongs to a different
  // importer and is not this one's to delete.
  if (body.replace === true) {
    await pgq(`DELETE FROM page_views WHERE site_id = ? AND id LIKE ?`, [String(siteId), `${FATHOM_PAGE_VIEW_PREFIX}%`]).catch(() => {})
    await pgq(`DELETE FROM sessions WHERE site_id = ? AND id LIKE ?`, [String(siteId), `${FATHOM_SESSION_PREFIX}%`]).catch(() => {})
  }

  const now = new Date()
  let pageViews = 0
  let sessions = 0
  let sessBuf: Record<string, unknown>[] = []
  let pvBuf: Record<string, unknown>[] = []

  const FATHOM_CHUNK = 1000
  const flush = async (): Promise<void> => {
    for (let i = 0; i < sessBuf.length; i += FATHOM_CHUNK) {
      const s = buildInsert('sessions', sessBuf.slice(i, i + FATHOM_CHUNK))
      if (s)
        await db.unsafe(s.sql, s.params)
    }
    for (let i = 0; i < pvBuf.length; i += FATHOM_CHUNK) {
      const p = buildInsert('page_views', pvBuf.slice(i, i + FATHOM_CHUNK))
      if (p)
        await db.unsafe(p.sql, p.params)
    }
    sessBuf = []
    pvBuf = []
  }

  for (const record of records) {
    if (pageViews >= FATHOM_MAX_ROWS_PER_REQUEST)
      break
    const rows = synthesizeRecord(String(siteId), record, now, {
      pageView: FATHOM_PAGE_VIEW_PREFIX,
      session: FATHOM_SESSION_PREFIX,
    })
    for (const sRow of rows.sessions)
      sessBuf.push(sRow)
    for (const pRow of rows.pageViews)
      pvBuf.push(pRow)
    sessions += rows.sessions.length
    pageViews += rows.pageViews.length
    if (pvBuf.length >= FATHOM_CHUNK)
      await flush()
  }
  await flush()

  return json({
    ok: true,
    dryRun: false,
    imported: { pageViews, sessions, records: records.length },
    range: {
      from: isDay(body.fromDay) ? body.fromDay : read.export.from,
      to: isDay(body.toDay) ? body.toDay : read.export.to,
    },
    warnings,
  })
})

// ---------------------------------------------------------------------------
// Search Console (#25)
// ---------------------------------------------------------------------------
// The one thing our own tracker genuinely cannot see. Search engines strip the
// query from the referrer, so without this the entire organic channel is a
// single row saying "Google" — and "which searches bring people here" is the
// question every site owner asks first.
//
// SAME SERVICE-ACCOUNT PATH AS THE GA4 IMPORT, and that is what let #25 ship
// without answering the question it was blocked on. The concern in the issue was
// a standing Google dependency: an app registered with Google, a consent screen,
// verification for a sensitive scope, refresh tokens held for customers' Google
// accounts. A service account needs none of it. The customer creates the
// credential in their own Cloud project, grants it read access to their own
// property, and we register nothing.
//
// NOT VISITOR DATA, and therefore deliberately outside the erasure path. Rows
// describe searches, not visits: there is no visitor dimension in the API and
// none in the table. Google withholds low-volume queries before we see them, so
// the tail that could identify a person never arrives — which is also why this
// report needs no disclosure floor of its own, and why the count of withheld
// rows is surfaced rather than hidden (see the migration).

/** One request writes at most this many rows, so a big property cannot hang it. */
const SEARCH_MAX_ROWS_PER_REQUEST = 50_000

handlers.get('/api/sites/{siteId}/search', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  // The window helper yields ISO timestamps; this table is day-granular.
  const fromDay = String(from).slice(0, 10)
  const toDay = String(to).slice(0, 10)

  // CTR is computed here, never stored — see the migration. Summing clicks and
  // impressions and dividing once is also the only correct way to aggregate it:
  // averaging per-row CTRs weights a query with 2 impressions the same as one
  // with 20,000.
  const queries = await pgq(
    `SELECT query, SUM(clicks)::int AS clicks, SUM(impressions)::int AS impressions,
            SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position
     FROM search_queries
     WHERE site_id = ? AND date >= ? AND date <= ?
     GROUP BY query
     ORDER BY clicks DESC, impressions DESC
     LIMIT 25`,
    [String(siteId), fromDay, toDay],
  )

  const pages = await pgq(
    `SELECT path, SUM(clicks)::int AS clicks, SUM(impressions)::int AS impressions,
            SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position
     FROM search_queries
     WHERE site_id = ? AND date >= ? AND date <= ?
     GROUP BY path
     ORDER BY clicks DESC, impressions DESC
     LIMIT 25`,
    [String(siteId), fromDay, toDay],
  )

  const totals = await pgq(
    `SELECT SUM(clicks)::int AS clicks, SUM(impressions)::int AS impressions,
            SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position
     FROM search_queries WHERE site_id = ? AND date >= ? AND date <= ?`,
    [String(siteId), fromDay, toDay],
  )

  return json({
    range: { from: fromDay, to: toDay },
    totals: searchTotals(totals?.[0]),
    queries: (queries ?? []).map(searchRow),
    pages: (pages ?? []).map(searchRow),
    // Same honesty as the vitals report: this data has no country/device/browser
    // dimension, so the dashboard's filter bar cannot narrow it.
    filterable: false,
  })
})

/** Shape one grouped row, with CTR derived rather than stored. */
function searchRow(row: Row): Record<string, unknown> {
  const clicks = Number(row.clicks ?? 0)
  const impressions = Number(row.impressions ?? 0)
  return {
    ...(row.query !== undefined ? { query: String(row.query) } : { path: String(row.path) }),
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : 0,
    position: row.position === null || row.position === undefined ? null : Number(row.position),
  }
}

function searchTotals(row: Row): Record<string, unknown> {
  const clicks = Number(row?.clicks ?? 0)
  const impressions = Number(row?.impressions ?? 0)
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : 0,
    position: row?.position === null || row?.position === undefined ? null : Number(row.position),
  }
}

handlers.post('/api/sites/{siteId}/import/search-console', async (request) => {
  const siteId = request.params.siteId
  // Owner, not admin: this accepts a credential to somebody's Google property.
  const denied = await requireSiteOwner(request, siteId)
  if (denied)
    return denied

  const body = request.jsonBody ?? {}
  if (typeof body.property !== 'string' || !body.property.trim())
    return json({ error: 'property is required (for example "sc-domain:example.com").' }, 400)
  if (typeof body.key !== 'string' || !body.key.trim())
    return json({ error: 'key is required (the service-account JSON).' }, 400)

  const parsed = parseServiceAccountKey(body.key)
  if ('error' in parsed)
    return json({ error: parsed.error }, 400)

  const isDate = (v: unknown): boolean => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  if (body.from !== undefined && !isDate(body.from))
    return json({ error: 'from must be YYYY-MM-DD.' }, 400)
  if (body.to !== undefined && !isDate(body.to))
    return json({ error: 'to must be YYYY-MM-DD.' }, 400)

  let history: Awaited<ReturnType<typeof fetchSearchConsoleHistory>>
  try {
    history = await fetchSearchConsoleHistory({
      siteUrl: String(body.property),
      key: parsed.key,
      startDate: body.from as string | undefined,
      endDate: body.to as string | undefined,
    })
  }
  catch (err) {
    // 502: the failure is Google's answer (no access to the property, wrong
    // property kind), not ours, and the message is the actionable part.
    return json({ error: (err as Error).message }, 502)
  }

  let written = 0
  let capped = false
  let buffer: Record<string, unknown>[] = []
  const flush = async (): Promise<void> => {
    const stmt = buildSearchInsert(buffer)
    if (stmt)
      await pgq(stmt.sql, stmt.params)
    buffer = []
  }

  for (const record of history.records) {
    if (written >= SEARCH_MAX_ROWS_PER_REQUEST) {
      capped = true
      break
    }
    buffer.push({
      id: await searchRowId(String(siteId), record),
      site_id: String(siteId),
      date: record.date,
      query: record.query,
      path: record.path,
      clicks: record.clicks,
      impressions: record.impressions,
      position: record.position,
    })
    written++
    if (buffer.length >= 1000)
      await flush()
  }
  await flush()

  const warnings = searchImportWarnings({
    truncated: history.truncated,
    anonymized: history.anonymized,
    skipped: history.skipped,
  })
  if (capped)
    warnings.unshift(`This period has more search data than one import can take (over ${SEARCH_MAX_ROWS_PER_REQUEST.toLocaleString()} rows), so it is incomplete. Import it in shorter periods.`)

  return json({
    ok: true,
    imported: { rows: written },
    googleRows: history.rowCount,
    skipped: history.skipped,
    anonymized: history.anonymized,
    warnings,
  })
})

// ---------------------------------------------------------------------------
// BI connector (#25)
// ---------------------------------------------------------------------------
// One flat, groupable table for Looker Studio and anything else that speaks
// HTTP. See app/Analytics/connect.ts for why this is a dedicated route rather
// than share-token access to the whole Stats API: teaching every site-scoped
// endpoint to accept a token would loosen auth on the ones that write settings,
// add members and delete data, all to serve a read.
//
// Gated on the share token, which is already the long-lived, per-site,
// read-only credential an admin can rotate or revoke. A second kind of key with
// the same powers would mean an operator who revokes sharing still has a live
// credential to remember to find.
//
// NO .middleware('auth'): the token IS the credential, and a BI tool has no way
// to hold a one-hour bearer token. The route validates it against the site's own
// settings and can only read.

/**
 * Resolve the share token on the request, or the Response to return instead.
 *
 * Accepts it as `?token=` or as a bearer header, because Looker Studio's KEY
 * auth sends whatever the connector puts in the request and other BI tools
 * differ. 404 for an unknown site and 403 for a bad token, matching the rest of
 * the API — site ids are public, so distinguishing them leaks nothing.
 */
async function requireShareToken(request: HandlerRequest, siteId: string): Promise<Response | null> {
  const provided = String(
    request.query?.token
      || String(request.headers?.get?.('authorization') ?? '').replace(/^Bearer\s+/i, '')
      || '',
  )
  // The decision itself is `shareTokenVerdict`, a pure function, so every branch
  // is reachable from a test by calling it. When this logic was inline, the
  // mutation that replaced the token comparison with `if (false)` — turning the
  // endpoint into an open data export — survived the whole unit suite.
  const exists = await siteExists(siteId)
  const settings = exists ? await readSiteSettings(String(siteId)) : {}
  const expected = typeof settings.share_token === 'string' ? settings.share_token : ''
  const verdict = shareTokenVerdict(provided, expected, exists)
  return verdict.ok ? null : json({ error: verdict.error }, verdict.status)
}

handlers.get('/api/connect/{siteId}/fields', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireShareToken(request, siteId)
  if (denied)
    return denied
  return json({ fields: describeFields(), maxRows: CONNECT_MAX_ROWS })
})

handlers.get('/api/connect/{siteId}/report', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireShareToken(request, siteId)
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)

  const floor = await minSegmentSizeFor(String(siteId))
  const plan = planQuery({
    dimensions: parseFieldList(request.query?.dimensions),
    metrics: parseFieldList(request.query?.metrics),
    minSegmentSize: floor,
  })
  // 400, and the message names the field. A connector failure surfaces to the
  // user as an opaque "could not fetch data", so this text is the only
  // diagnostic anyone gets.
  if ('error' in plan)
    return json({ error: plan.error }, 400)

  const rows = await pgq(plan.sql, [String(siteId), from, to, ...plan.havingParams])
  const shaped = (rows ?? []).map((row: Row) => shapeRow(row, plan.dimensions, plan.metrics))

  return json({
    range: { from, to },
    fields: [...plan.dimensions, ...plan.metrics],
    rows: shaped,
    // Said out loud rather than left to be inferred from a round number. A BI
    // tool that silently receives the cap draws a chart of part of the data.
    truncated: shaped.length >= CONNECT_MAX_ROWS,
  })
})

// ---------------------------------------------------------------------------
// Saved segments (#23)
// ---------------------------------------------------------------------------
// A segment is a named filter combination, stored as the same key/value bag the
// Stats API reads from the query string — so applying one is a merge, not a
// translation. Reading is a viewer right and writing is admin, matching funnels
// and goals: a segment holds no credential, and its results are numbers a viewer
// already reaches.
//
// Apply with `?segment=<id>` on any report endpoint. Request params win over the
// saved definition, because a segment is a starting point the reader narrows by
// clicking, and a save that overrode the last click would feel broken.

/** Validate a segment's filter bag, reusing the live grammar rather than a copy. */
function validateSegmentFilters(raw: unknown): { error: string } | { filters: Record<string, string> } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { error: 'filters must be an object of filter params' }

  const bag = raw as Record<string, unknown>
  for (const [param, value] of Object.entries(bag)) {
    if (!parseFilterKey(param))
      return { error: `unknown filter: ${param}` }
    if (typeof value !== 'string' || value === '')
      return { error: `filter ${param} needs a non-empty string value` }
  }

  const specs = collectFilters(bag)
  if (!specs.length)
    return { error: 'a segment needs at least one filter' }

  const validated = validateFilters(specs)
  if ('error' in validated)
    return { error: validated.error }

  const filters: Record<string, string> = {}
  for (const [param, value] of Object.entries(bag))
    filters[param] = String(value)
  return { filters }
}

function segmentOut(row: Row): Record<string, unknown> {
  return {
    id: row.id,
    site_id: row.site_id,
    name: row.name,
    filters: parseSegmentFilters(text(row.filters)),
    created_at: row.created_at,
  }
}

handlers.get('/api/sites/{siteId}/segments', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const rows = await pgq(`SELECT * FROM segments WHERE site_id = ? ORDER BY created_at DESC`, [String(siteId)])
  return json({ segments: (rows ?? []).map(segmentOut) })
})

handlers.post('/api/sites/{siteId}/segments', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const body = request.jsonBody ?? {}
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 128) : ''
  if (!name)
    return json({ error: 'name is required' }, 400)

  const validated = validateSegmentFilters(body.filters)
  if ('error' in validated)
    return json({ error: validated.error }, 400)

  const count = (await pgq(`SELECT COUNT(*) AS n FROM segments WHERE site_id = ?`, [String(siteId)]))?.[0]?.n
  if (Number(count ?? 0) >= 50)
    return json({ error: 'segment limit reached (50)' }, 409)

  const id = randomId()
  const now = new Date().toISOString()
  await pgq(
    `INSERT INTO segments (id, site_id, name, filters, created_at) VALUES (?, ?, ?, ?, ?)`,
    [id, String(siteId), name, JSON.stringify(validated.filters), now],
  )
  const row = (await pgq(`SELECT * FROM segments WHERE id = ?`, [id]))?.[0]
  return json({ segment: segmentOut(row) }, 201)
})

handlers.patch('/api/sites/{siteId}/segments/{segmentId}', async (request) => {
  const siteId = request.params.siteId
  const segmentId = request.params.segmentId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied

  const existing = (await pgq(`SELECT * FROM segments WHERE id = ? AND site_id = ? LIMIT 1`, [String(segmentId), String(siteId)]))?.[0]
  if (!existing)
    return json({ error: 'Segment not found' }, 404)

  const body = request.jsonBody ?? {}
  const updates: Record<string, unknown> = {}

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 128) : ''
    if (!name)
      return json({ error: 'name cannot be empty' }, 400)
    updates.name = name
  }

  if (body.filters !== undefined) {
    const validated = validateSegmentFilters(body.filters)
    if ('error' in validated)
      return json({ error: validated.error }, 400)
    updates.filters = JSON.stringify(validated.filters)
  }

  if (!Object.keys(updates).length)
    return json({ error: 'nothing to update' }, 400)

  updates.updated_at = new Date().toISOString()

  // Column names come from the fixed set above, never the request body.
  const columns = Object.keys(updates)
  await pgq(
    `UPDATE segments SET ${columns.map(c => `${c} = ?`).join(', ')} WHERE id = ? AND site_id = ?`,
    [...columns.map(c => updates[c]), String(segmentId), String(siteId)],
  )
  const row = (await pgq(`SELECT * FROM segments WHERE id = ?`, [String(segmentId)]))?.[0]
  return json({ segment: segmentOut(row) })
})

handlers.delete('/api/sites/{siteId}/segments/{segmentId}', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  await pgq(`DELETE FROM segments WHERE id = ? AND site_id = ?`, [String(request.params.segmentId), String(siteId)])
  return json({ ok: true })
})

/** The filter grammar itself, so a client can build a segment UI without hardcoding it. */

handlers.get('/api/filters', async () => {
  return json({
    dimensions: Object.keys(FILTER_COLUMNS),
    operators: FILTER_OPS,
    // Spelled out rather than left to a doc page that will drift from the code.
    syntax: '<dimension>[__<operator>]=<value>, e.g. path__matches=^/blog/',
    limits: { maxFilters: MAX_FILTERS, maxPatternLength: MAX_PATTERN_LENGTH },
  })
})

// ---------------------------------------------------------------------------
// Shareable read-only links (management API)
// ---------------------------------------------------------------------------
// The owner mints a per-site share token; anyone with `?share=<token>` gets a
// READ-ONLY dashboard for that site (the view layer hides all management). The
// token lives in the site's existing `settings` JSON (no schema change) and is
// revocable/rotatable. Management stays bearer-authed + owner-scoped, so a share
// viewer can never create/delete anything.

/** Read a site's settings JSON (tolerant of null/legacy non-JSON). */
async function readSiteSettings(siteId: string): Promise<Record<string, unknown>> {
  const rows = await pgq(`SELECT settings FROM sites WHERE id = ?`, [String(siteId)])
  try {
    return JSON.parse(text(rows?.[0]?.settings) || '{}') || {}
  }
  catch {
    return {}
  }
}

handlers.post('/api/sites/{siteId}/share', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  // Rotate on every POST: a fresh token invalidates any previously-shared link.
  const token = createHash('sha256').update(`${siteId}|${randomId()}|share`).digest('hex').slice(0, 32)
  const settings = await readSiteSettings(siteId)
  settings.share_token = token
  await pgq(`UPDATE sites SET settings = ? WHERE id = ?`, [JSON.stringify(settings), String(siteId)])
  return json({ token, path: `/dashboard?site=${encodeURIComponent(String(siteId))}&share=${token}` })
})

handlers.delete('/api/sites/{siteId}/share', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'admin')
  if (denied)
    return denied
  const settings = await readSiteSettings(siteId)
  delete settings.share_token
  await pgq(`UPDATE sites SET settings = ? WHERE id = ?`, [JSON.stringify(settings), String(siteId)])
  return json({ ok: true })
})

// ---------------------------------------------------------------------------
// Visitor timelines
// ---------------------------------------------------------------------------
// One visitor's visits, for a site whose owner turned on "Remember returning
// visitors" (sites.visitor_window_days > 1). Off, both answer 409 rather than a
// one-day stub: on a daily-reset site a "visitor" is one person on one day, and
// the aggregate reports already say everything about that. See
// app/Analytics/visitors.ts for what the data is and is not.
//
// Viewer, like every other report: a teammate who can read the aggregate can
// read how it breaks down. Share links never reach these, since they are
// authenticated endpoints and a share link carries no user.

const TIMELINES_OFF = 'Visitor timelines are off for this site. The site owner can turn on "Remember returning visitors" in site settings.'

handlers.get('/api/sites/{siteId}/visitors', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  if (!(await timelinesEnabled(String(siteId))))
    return json({ error: TIMELINES_OFF, enabled: false }, 409)
  const { from, to } = await siteWindow(request, siteId)
  const flt = await readFiltersWithSegment(request, siteId)
  if (flt.error)
    return json({ error: flt.error }, flt.error === 'Segment not found' ? 404 : 400)
  const limit = Number(request.query?.limit) || VISITOR_LIST_LIMIT
  try {
    return json({ visitors: await listVisitors(String(siteId), from, to, flt.sql, flt.params, limit) })
  }
  catch (error) {
    const bad = invalidPatternMessage(error)
    if (bad)
      return json({ error: bad }, 400)
    throw error
  }
})

handlers.get('/api/sites/{siteId}/visitors/{visitorId}', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  if (!(await timelinesEnabled(String(siteId))))
    return json({ error: TIMELINES_OFF, enabled: false }, 409)
  const timeline = await visitorTimeline(String(siteId), String(request.params.visitorId))
  if (!timeline)
    return json({ error: 'No visitor with that id on this site' }, 404)
  return json({ visitor: timeline })
})

// ---------------------------------------------------------------------------
// Data deletion / erasure (management API)
// ---------------------------------------------------------------------------
// Operator + GDPR erasure. Owner-scoped. Visitor-level analytics live in these
// five tables (all keyed by site_id, and by the pseudonymous visitor_id).
//
// web_vitals carries a visitor_id for this reason alone — nothing reads it, and
// no vitals report groups by one. It is there so that this list can stay the
// complete answer to "delete everything you hold about this visitor" (#41).
// Delete children before sessions so `custom_events_session_id_fk` and
// `conversions_session_id_fk` never fail with 23503 on PostgreSQL.
const EVENT_TABLES = ['conversions', 'custom_events', 'page_views', 'web_vitals', 'sessions'] as const

/** Delete rows from every event table for a site, optionally scoped to one
 * visitor. Uses COUNT(*)::int via CTE so large erasures never stream millions
 * of rows into Bun heap. */
async function eraseRows(siteId: string, visitorId?: string): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {}
  for (const t of EVENT_TABLES) {
    const rows = visitorId
      ? await pgq(`WITH del AS (DELETE FROM "${t}" WHERE site_id = ? AND visitor_id = ? RETURNING 1) SELECT COUNT(*)::int AS n FROM del`, [String(siteId), String(visitorId)])
      : await pgq(`WITH del AS (DELETE FROM "${t}" WHERE site_id = ? RETURNING 1) SELECT COUNT(*)::int AS n FROM del`, [String(siteId)])
    deleted[t] = Number(rows?.[0]?.n ?? 0)
  }
  return deleted
}

// Wipe all analytics data for a site (keeps the site and its goals config).
handlers.delete('/api/sites/{siteId}/data', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteOwner(request, siteId)
  if (denied)
    return denied
  const deleted = await eraseRows(siteId)
  return json({ ok: true, deleted })
})

// GDPR erasure for a single visitor id. The id is a 24h-rotating per-site hash,
// so this covers the rows sharing it (in practice one UTC day) — there is no
// durable key that could reach further back, by design.
handlers.delete('/api/sites/{siteId}/visitors/{visitorId}', async (request) => {
  const siteId = request.params.siteId
  const visitorId = request.params.visitorId
  const denied = await requireSiteOwner(request, siteId)
  if (denied)
    return denied
  const deleted = await eraseRows(siteId, visitorId)
  return json({
    ok: true,
    visitor_id: String(visitorId),
    deleted,
    note: 'visitor_id is a rotating hash; erasure reaches only rows sharing it (one UTC day, or one block of days on a site with visitor timelines on).',
  })
})

handlers.get('/api/sites/{siteId}/stats', async (request) => {
  const siteId = request.params.siteId
  // A viewer on this site, or a read key issued for it (#67).
  const denied = await requireSiteRead(request, siteId)
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const flt = await readFiltersWithSegment(request, siteId)
  if (flt.error)
    return json({ error: flt.error }, flt.error === 'Segment not found' ? 404 : 400)
  const withheld = await suppressedResponse(siteId, from, to, flt)
  if (withheld)
    return withheld
  const result = await filteredQuery(
    `SELECT COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors, COUNT(DISTINCT session_id) AS sessions
    FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?${flt.sql}`,
    [siteId, from, to, ...flt.params],
  )
  if ('response' in result)
    return result.response
  const row = result.rows[0]
  return json({
    views: Number(row?.views ?? 0),
    visitors: Number(row?.visitors ?? 0),
    sessions: Number(row?.sessions ?? 0),
    range: { from, to },
  })
})

handlers.get('/api/sites/{siteId}/timeseries', async (request) => {
  const siteId = request.params.siteId
  // A viewer on this site, or a read key issued for it (#67).
  const denied = await requireSiteRead(request, siteId)
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const flt = await readFiltersWithSegment(request, siteId)
  if (flt.error)
    return json({ error: flt.error }, flt.error === 'Segment not found' ? 404 : 400)
  const withheld = await suppressedResponse(siteId, from, to, flt)
  if (withheld)
    return withheld
  const result = await filteredQuery(
    `SELECT LEFT(timestamp, 10) AS day, COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
    FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?${flt.sql}
    GROUP BY LEFT(timestamp, 10) ORDER BY day ASC`,
    [siteId, from, to, ...flt.params],
  )
  if ('response' in result)
    return result.response
  return json({ series: result.rows })
})

handlers.get('/api/sites/{siteId}/pages', async (request) => {
  const siteId = request.params.siteId
  // A viewer on this site, or a read key issued for it (#67).
  const denied = await requireSiteRead(request, siteId)
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const flt = await readFiltersWithSegment(request, siteId)
  if (flt.error)
    return json({ error: flt.error }, flt.error === 'Segment not found' ? 404 : 400)
  const withheld = await suppressedResponse(siteId, from, to, flt)
  if (withheld)
    return withheld
  const result = await filteredQuery(
    `SELECT path, COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
    FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?${flt.sql}
    GROUP BY path ORDER BY views DESC LIMIT 20`,
    [siteId, from, to, ...flt.params],
  )
  if ('response' in result)
    return result.response
  return json({ pages: result.rows })
})

handlers.get('/api/sites/{siteId}/referrers', async (request) => {
  const siteId = request.params.siteId
  // A viewer on this site, or a read key issued for it (#67).
  const denied = await requireSiteRead(request, siteId)
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const flt = await readFiltersWithSegment(request, siteId)
  if (flt.error)
    return json({ error: flt.error }, flt.error === 'Segment not found' ? 404 : 400)
  const withheld = await suppressedResponse(siteId, from, to, flt)
  if (withheld)
    return withheld
  const result = await filteredQuery(
    `SELECT referrer_source AS source, COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
    FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?${flt.sql}
    GROUP BY referrer_source ORDER BY views DESC LIMIT 20`,
    [siteId, from, to, ...flt.params],
  )
  if ('response' in result)
    return result.response
  return json({ referrers: result.rows })
})

// Owner-gated "top <dimension>" reports over page_views, so every dashboard
// breakdown has a documented JSON endpoint too (issue #15). `column` is always a
// fixed literal from the registrations below (never user input), so
// interpolating it into the query is safe.
/**
 * `floorRows` applies the disclosure minimum to each ROW, not to the report.
 *
 * `suppressedResponse` below withholds a whole report when FILTERS narrowed the
 * population past the floor — "the disclosure comes from narrowing, not from
 * smallness", which is right for country: a list saying three people visited
 * from Iceland identifies nobody, because Iceland is four hundred thousand
 * people and three of them came.
 *
 * A subdivision is not that. It is already a narrowing, applied by the visitor's
 * own location rather than by a filter, and a state with two visitors on a site
 * with two thousand is a much smaller haystack than any country. So the regions
 * breakdown holds every row under the minimum back and reports them together as
 * "Other" — the traffic still counts, and nobody can point at where it came
 * from.
 */
export async function handleTopDimension(request: AnalyticsRequest, column: string, key: string, opts: { floorRows?: boolean } = {}): Promise<Response> {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const flt = await readFiltersWithSegment(request, siteId)
  if (flt.error)
    return json({ error: flt.error }, flt.error === 'Segment not found' ? 404 : 400)
  const withheld = await suppressedResponse(siteId, from, to, flt)
  if (withheld)
    return withheld
  // Floored dimensions are grouped in full and cut below, because the rows
  // that fall under the minimum have to be SUMMED, and a LIMIT applied first
  // would compute "Other" from the top twenty instead of from everything.
  // Bounded either way: there are about four thousand ISO subdivisions, and a
  // site only has city rows for the towns it actually saw.
  const result = await filteredQuery(
      `SELECT ${column} AS name, COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
      FROM page_views WHERE site_id = ? AND timestamp >= ? AND timestamp <= ? AND ${column} IS NOT NULL AND ${column} <> ''${flt.sql}
      GROUP BY ${column} ORDER BY views DESC${opts.floorRows ? '' : ' LIMIT 20'}`,
    [siteId, from, to, ...flt.params],
  )
  if ('response' in result)
    return result.response
  if (!opts.floorRows)
    return json({ [key]: result.rows })

  // The fold is shared with the dashboard panel rather than written twice —
  // see app/Analytics/regions.ts. Two spellings of one threshold would show
  // one figure in the panel and another through the API for the same day.
  const folded = foldRegions(
    (result.rows as Array<Record<string, unknown>>).map(r => ({
      region: r.name == null ? null : String(r.name),
      views: Number(r.views),
      visitors: Number(r.visitors),
    })),
    await minSegmentSizeFor(String(siteId)),
    20,
  )
  const rows: Array<Record<string, unknown>> = folded.rows.map(r => ({ name: r.region, views: r.views, visitors: r.visitors }))
  // Cannot collide with a real value: regions are ISO codes like "US-CA" and
  // cities carry one as a prefix, "US-CA:San Diego".
  if (folded.other)
    rows.push({ name: 'Other', views: folded.other.views, visitors: folded.other.visitors })
  return json({ [key]: rows })
}

// Empty for every site that has not opted in, which is the honest answer rather
// than a 404: the dimension exists, this site has no rows for it. The disclosure
// floor matters more here than anywhere else — a country with four thousand
// visitors can hold a state with three — and it applies unchanged, because
// `topDimension` runs every dimension through the same `suppressedResponse`.
// Cities, `US-CA:San Diego`. Floored for the same reason as regions and with
// more cause: a town is a far smaller haystack than a state. Empty for every
// site that has not opted in.

// Custom events, by name.
handlers.get('/api/sites/{siteId}/events', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const rows = await pgq(
    `SELECT name, COUNT(*) AS events, COUNT(DISTINCT visitor_id) AS visitors
    FROM custom_events WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?
    GROUP BY name ORDER BY events DESC LIMIT 20`,
    [siteId, from, to],
  )
  return json({ events: rows ?? [] })
})

// Entry pages (session first page).
handlers.get('/api/sites/{siteId}/entry-pages', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const rows = await pgq(
    `SELECT entry_path AS path, COUNT(*) AS sessions, COUNT(DISTINCT visitor_id) AS visitors
    FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at <= ?
    GROUP BY entry_path ORDER BY sessions DESC LIMIT 20`,
    [siteId, from, to],
  )
  return json({ entry_pages: rows ?? [] })
})

// Exit pages (session last page).
handlers.get('/api/sites/{siteId}/exit-pages', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  const { from, to } = await siteWindow(request, siteId)
  const rows = await pgq(
    `SELECT exit_path AS path, COUNT(*) AS sessions, COUNT(DISTINCT visitor_id) AS visitors
    FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at <= ?
    GROUP BY exit_path ORDER BY sessions DESC LIMIT 20`,
    [siteId, from, to],
  )
  return json({ exit_pages: rows ?? [] })
})

// Current visitors: unique visitors in the last ~5 minutes. Polled by the
// dashboard to keep the live count fresh without a reload (issue #20).
handlers.get('/api/sites/{siteId}/realtime', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  // The polling fallback for a browser that cannot hold the stream below. The
  // same snapshot the stream sends (app/Analytics/realtime.ts), so switching
  // between them never changes the numbers.
  return json(await sharedSnapshot(String(siteId)))
})

// Live visitors as Server-Sent Events: one long-lived response per open
// dashboard, fed by a single per-process ticker and by /collect as page views
// arrive. See app/Analytics/realtime.ts for why this scales with watched sites
// rather than with watchers. The role is checked once, when the stream opens.
handlers.get('/api/sites/{siteId}/live', async (request) => {
  const siteId = request.params.siteId
  const denied = await requireSiteRole(request, siteId, 'viewer')
  if (denied)
    return denied
  return openLiveStream(String(siteId))
})

// ---------------------------------------------------------------------------
// Tracker script + health
// ---------------------------------------------------------------------------

// The tracker script is a STATIC asset (`public/script.js`), not a route: the
// views server only forwards `/api/*` and mutating methods to this backend, so
// a GET route here would be unreachable from the public origin. Serving it
// statically also lets it derive its own collect origin from `document
// .currentScript.src`, so one asset works on every host that fronts this app.

/**
 * `geo` reports whether the IP-to-country database is actually loadable on this
 * box — not whether it was configured, whether it was fetched, or whether the
 * code that reads it exists.
 *
 * It is here because country resolution fails *silently* by design: a missing
 * database returns null so that a geo problem can never cost a pageview
 * (`app/Analytics/geo.ts`). That is the right trade, and it means a broken
 * deploy looks exactly like a site with no visitors — which is the failure mode
 * that let country stay empty for the entire life of the product. The file is
 * gitignored and fetched by the deploy workflow, so "did it reach the server"
 * is otherwise unanswerable without shell access.
 *
 * Safe to expose unauthenticated: it is one boolean about our own
 * configuration. It reveals nothing about any site, visitor, or address, and
 * `/api/health` is already public.
 */
//
// `geo` rides along as a reported fact rather than a probe, so it never flips
// the status to 503. A missing country database is a degraded feature, not an
// outage — the trade the module above describes — and paging someone at 3am
// because an optional lookup table went stale would be the wrong call. It stays
// in the body so the answer is one request away when someone asks why country
// is empty.
// ---------------------------------------------------------------------------
// Capacity (for StatusHQ)
// ---------------------------------------------------------------------------
// Whether it is time to add a server or a bigger one, in the Oh Dear health
// schema that StatusHQ reads (app/Analytics/capacity.ts). The check names and
// numbers describe the infrastructure, so it answers only to StatusHQ's
// `oh-dear-health-check-secret` header (tokensMatch, constant time), and is off
// (404) until ANALYTICSHQ_HEALTH_SECRET is set.
handlers.get('/api/health/capacity', async (request) => {
  const secret = String(process.env.ANALYTICSHQ_HEALTH_SECRET ?? '')
  if (!secret)
    return json({ error: 'Not found' }, 404)
  if (!tokensMatch(String(request.headers?.get('oh-dear-health-check-secret') ?? ''), secret))
    return json({ error: 'Forbidden' }, 403)

  const mem = meminfo()
  const gw = gatewayMemory()
  const du = disk('/')
  const report = await capacityReport([
    () => liveStreamsCheck(liveStats().streams, maxStreams()),
    () => loopbackPortsCheck(loopbackConnections() ?? 0, portRangeSize() ?? 28232),
    () => gatewayMemoryCheck(gw.current, gw.high),
    () => hostMemoryCheck(mem.totalKb, mem.availableKb),
    () => cpuLoadCheck(load15(), coreCount()),
    () => diskCheck(du.usedPct, du.freeGb),
    async () => {
      const row = (await pgq(`SELECT current_setting('max_connections')::int AS max, (SELECT count(*) FROM pg_stat_activity) AS used`, []))?.[0]
      return dbConnectionsCheck(row ? Number(row.used) : null, row ? Number(row.max) : null)
    },
  ])
  return new Response(JSON.stringify(report), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
})

// ---------------------------------------------------------------------------
// Viewer preferences
// ---------------------------------------------------------------------------
// The dashboard renders the chart in the reader's own timezone. The browser
// knows it (Intl) and the server render does not, so the dashboard posts it here
// once and the answer rides in a cookie on every later render. No account and
// no site involved: it says how to display times, not anything about a site, so
// it needs no auth, and it is validated on every read as well as here.

handlers.post('/api/prefs/timezone', async (request) => {
  const body = request.jsonBody ?? {}
  const tz = validTimeZone(body.tz)
  if (!tz)
    return json({ error: 'tz must be an IANA timezone name, such as America/Los_Angeles' }, 400)
  const env = String(process.env.APP_ENV ?? process.env.NODE_ENV ?? '').toLowerCase()
  const secure = !['', 'local', 'development', 'dev', 'test', 'testing'].includes(env)
  return new Response(JSON.stringify({ tz }), {
    status: 200,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Set-Cookie': tzCookie(tz, secure) },
  })
})

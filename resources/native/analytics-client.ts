import type { LocalDiscoverySnapshot } from './desktop-sync'
import {
  craftHandle,
  deleteLocalProject,
  deleteSecureSecret,
  exportNativeFile,
  fetchLocalDiscoverySnapshot,
  isLocalDesktopAgentAvailable,
  notifyOtherWindows,
  openNativeSettingsWindow,
  preloadNativeSettingsWindow,
  postSaveLocalProject,
  postSelectLocalProject,
  readCraftStorage,
  readSecureSecret,
  saveDesktopDiscoverySettings,
  writeCraftStorage,
  writeSecureSecret,
} from './desktop-sync'
import { countryFlagEmoji } from './world-paths'

export type AnalyticsRange = '24h' | '7d' | '30d' | '90d'

export interface AnalyticsProfile {
  id: string
  name: string
  url: string
  siteId: string
  readKey: string
  source?: 'saved' | 'stacks' | 'env'
  localPath?: string
  envFile?: string
  createdAt: string
}

export interface AnalyticsPreviousKpis {
  pageviews: number
  visitors: number
  sessions: number
  bounceRate: number
  avgDurationSeconds: number
}

export interface AnalyticsSeriesPoint {
  bucket: string
  pageviews: number
  visitors: number
}

export interface AnalyticsCountryRow {
  code: string
  name: string
  flag: string
  count: number
  visitors: number
}

export interface AnalyticsVitalRow {
  metric: string
  value: number | null
  samples: number
  rating: 'good' | 'needs-improvement' | 'poor' | 'none'
}

export interface AnalyticsLivePoint {
  country: string
  label: string
  visitors: number
  at?: [number, number]
}

export interface AnalyticsLiveSnapshot {
  activeVisitors: number
  topPages: Array<{ path: string, visitors: number }>
  locations: Array<{ label: string, country: string, visitors: number }>
  points: AnalyticsLivePoint[]
  updatedAt?: string
}

export interface AnalyticsGeoSubRow {
  code: string
  name: string
  countryCode: string
  flag: string
  count: number
  visitors: number
}

export interface AnalyticsSummary {
  pageviews: number
  visitors: number
  sessions: number
  bounceRate: number
  avgDurationSeconds: number
  realtimeVisitors: number
  previous: AnalyticsPreviousKpis | null
  timeseries: AnalyticsSeriesPoint[]
  previousSeries: AnalyticsSeriesPoint[]
  topPages: Array<{ path: string, pageviews: number, visitors: number }>
  entryPages: Array<{ path: string, entries: number }>
  exitPages: Array<{ path: string, exits: number }>
  referrers: Array<{ source: string, pageviews: number, visitors: number }>
  countries: AnalyticsCountryRow[]
  regions: AnalyticsGeoSubRow[]
  cities: AnalyticsGeoSubRow[]
  devices: Array<{ device: string, count: number }>
  browsers: Array<{ browser: string, count: number }>
  operatingSystems: Array<{ os: string, count: number }>
  utmSources: Array<{ source: string, count: number }>
  utmMediums: Array<{ medium: string, count: number }>
  utmCampaigns: Array<{ campaign: string, count: number }>
  events: Array<{ name: string, count: number, visitors: number }>
  goals: Array<{ name: string, conversions: number, rate: number, revenueMinor: number }>
  vitals: AnalyticsVitalRow[]
  vitalsByDevice: Record<string, AnalyticsVitalRow[]>
  live: AnalyticsLiveSnapshot
}

export interface AnalyticsUsageMeter {
  label: string
  used: number
  limit: number | null
}

export interface AnalyticsConnectSession {
  host: string
  code: string
  confirmCode?: string
  approveUrl: string
}

export interface CachedDashboardSnapshot {
  summary: AnalyticsSummary
  usage: AnalyticsUsageMeter[]
  fetchedAt: string
  cached: boolean
}

export const DEFAULT_ANALYTICS_URL = 'https://analyticshq.org'
const STORAGE_KEY = 'analyticshq.native.profiles.v2'
const LEGACY_STORAGE_KEY = 'analyticshq.native.profiles.v1'
const RANGE_STORAGE_KEY = 'analyticshq.native.range.v1'
const SNAPSHOT_PREFIX = 'analyticshq.native.snapshot.'

interface StoredProfileMeta {
  id: string
  name: string
  url: string
  siteId: string
  /** Stored only when secureStorage is unavailable; otherwise held in Keychain/Keystore. */
  readKey?: string
  source?: 'saved' | 'stacks' | 'env'
  localPath?: string
  envFile?: string
  createdAt: string
}

interface StoredProfiles {
  activeId: string
  profiles: AnalyticsProfile[]
}

const keyCache = new Map<string, string>()

export function emptyAnalyticsSummary(): AnalyticsSummary {
  return {
    pageviews: 0,
    visitors: 0,
    sessions: 0,
    bounceRate: 0,
    avgDurationSeconds: 0,
    realtimeVisitors: 0,
    previous: null,
    timeseries: [],
    previousSeries: [],
    topPages: [],
    entryPages: [],
    exitPages: [],
    referrers: [],
    countries: [],
    regions: [],
    cities: [],
    devices: [],
    browsers: [],
    operatingSystems: [],
    utmSources: [],
    utmMediums: [],
    utmCampaigns: [],
    events: [],
    goals: [],
    vitals: [],
    vitalsByDevice: {},
    live: { activeVisitors: 0, topPages: [], locations: [], points: [] },
  }
}

export function normalizeAnalyticsHost(raw: string | undefined | null): string {
  const trimmed = String(raw ?? '').trim() || DEFAULT_ANALYTICS_URL
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(withProto)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    throw new Error('URL must start with https:// or http://')
  return parsed.origin
}

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  }
  catch {
    return false
  }
}

export function makeProfileId(url: string, siteId: string): string {
  const cleanHost = url.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
  const cleanSite = siteId.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
  return `${cleanHost}__${cleanSite || 'default'}`
}

export function maskAnalyticsKey(key: string): string {
  const k = key.trim()
  if (k.length <= 12)
    return k ? `${k.slice(0, 4)}...` : ''
  return `${k.slice(0, 10)}...${k.slice(-4)}`
}

export function getStoredRange(): AnalyticsRange {
  const raw = readCraftStorage(RANGE_STORAGE_KEY)
  if (raw === '24h' || raw === '7d' || raw === '30d' || raw === '90d')
    return raw
  return '7d'
}

export function setStoredRange(next: AnalyticsRange): void {
  writeCraftStorage(RANGE_STORAGE_KEY, next)
}

function secretKeyFor(id: string): string {
  return `analyticshq.readKey.${id}`
}

export function loadProfiles(): StoredProfiles {
  const raw = readCraftStorage(STORAGE_KEY) || readCraftStorage(LEGACY_STORAGE_KEY)
  if (!raw)
    return { activeId: '', profiles: [] }
  try {
    const parsed = JSON.parse(raw) as { activeId?: string, profiles?: StoredProfileMeta[] }
    const list = Array.isArray(parsed.profiles) ? parsed.profiles : []
    const profiles: AnalyticsProfile[] = []
    for (const p of list) {
      if (!p || !p.id || !p.url)
        continue
      const cached = keyCache.get(p.id) || p.readKey || ''
      if (cached)
        keyCache.set(p.id, cached)
      if (!cached && !p.siteId)
        continue
      profiles.push({
        id: p.id,
        name: p.name || p.siteId || p.url,
        url: p.url,
        siteId: p.siteId || 'default',
        readKey: cached,
        source: p.source,
        localPath: p.localPath,
        envFile: p.envFile,
        createdAt: p.createdAt || new Date().toISOString(),
      })
    }
    const activeId = parsed.activeId && profiles.some(p => p.id === parsed.activeId)
      ? parsed.activeId
      : (profiles[0]?.id ?? '')
    return { activeId, profiles }
  }
  catch {
    return { activeId: '', profiles: [] }
  }
}

export async function hydrateSecureProfiles(): Promise<StoredProfiles> {
  const store = loadProfiles()
  let mutated = false
  for (const p of store.profiles) {
    if (!p.readKey) {
      const secret = await readSecureSecret(secretKeyFor(p.id))
      if (secret) {
        p.readKey = secret
        keyCache.set(p.id, secret)
        mutated = true
      }
    }
    else {
      keyCache.set(p.id, p.readKey)
      void writeSecureSecret(secretKeyFor(p.id), p.readKey)
    }
  }
  if (mutated)
    saveProfiles(store)
  return store
}

export function saveProfiles(store: StoredProfiles): void {
  const hasSec = Boolean(craftHandle()?.secureStorage?.set)
  const serialized: { activeId: string, profiles: StoredProfileMeta[] } = {
    activeId: store.activeId,
    profiles: store.profiles.map((p) => {
      if (p.readKey) {
        keyCache.set(p.id, p.readKey)
        if (hasSec)
          void writeSecureSecret(secretKeyFor(p.id), p.readKey)
      }
      return {
        id: p.id,
        name: p.name,
        url: p.url,
        siteId: p.siteId,
        ...(hasSec ? {} : { readKey: p.readKey }),
        source: p.source,
        localPath: p.localPath,
        envFile: p.envFile,
        createdAt: p.createdAt,
      }
    }),
  }
  writeCraftStorage(STORAGE_KEY, JSON.stringify(serialized))
}

export function activeProfile(): AnalyticsProfile | null {
  const store = loadProfiles()
  return store.profiles.find(p => p.id === store.activeId) ?? store.profiles[0] ?? null
}

export function upsertProfile(input: { url: string, siteId: string, readKey: string, name?: string }): AnalyticsProfile {
  const url = normalizeAnalyticsHost(input.url)
  const siteId = input.siteId.trim()
  const readKey = input.readKey.trim()
  const name = (input.name ?? '').trim() || siteId || new URL(url).hostname
  const store = loadProfiles()
  const existing = store.profiles.find(p => p.url === url && p.siteId === siteId)
  if (existing) {
    existing.readKey = readKey
    existing.name = name
    existing.source = 'saved'
    keyCache.set(existing.id, readKey)
    store.activeId = existing.id
    saveProfiles(store)
    void postSaveLocalProject({ url, project: siteId, readKey, name })
    notifyOtherWindows({ type: 'hq:sync', reason: 'saved' })
    return existing
  }
  const id = makeProfileId(url, siteId)
  const created: AnalyticsProfile = {
    id,
    name,
    url,
    siteId,
    readKey,
    source: 'saved',
    createdAt: new Date().toISOString(),
  }
  keyCache.set(id, readKey)
  store.profiles.push(created)
  store.activeId = created.id
  saveProfiles(store)
  void postSaveLocalProject({ url, project: siteId, readKey, name })
  notifyOtherWindows({ type: 'hq:sync', reason: 'saved' })
  return created
}

export function selectProfile(id: string): AnalyticsProfile | null {
  const store = loadProfiles()
  const target = store.profiles.find(p => p.id === id)
  if (!target)
    return null
  store.activeId = target.id
  saveProfiles(store)
  void postSelectLocalProject(target.id)
  notifyOtherWindows({ type: 'hq:sync', reason: 'selected' })
  return target
}

export function removeProfile(id?: string): void {
  const store = loadProfiles()
  const targetId = id || store.activeId
  store.profiles = store.profiles.filter(p => p.id !== targetId)
  store.activeId = store.profiles[0]?.id ?? ''
  if (targetId) {
    keyCache.delete(targetId)
    void deleteSecureSecret(secretKeyFor(targetId))
    void deleteLocalProject(targetId)
  }
  saveProfiles(store)
  notifyOtherWindows({ type: 'hq:sync', reason: 'removed' })
}

function mergeDiscoveredProfiles(snapshot: LocalDiscoverySnapshot): StoredProfiles {
  const existing = loadProfiles()
  const manualOnly = existing.profiles.filter(p => !p.source || p.source === 'saved')
  const merged: AnalyticsProfile[] = []
  const seen = new Set<string>()

  for (const raw of snapshot.profiles) {
    if (!raw.url || !raw.readKey || !raw.project)
      continue
    const key = `${raw.url}|${raw.project}`
    if (seen.has(key))
      continue
    seen.add(key)
    keyCache.set(raw.id, raw.readKey)
    merged.push({
      id: raw.id,
      name: raw.name,
      url: raw.url,
      siteId: raw.project,
      readKey: raw.readKey,
      source: raw.source ?? 'env',
      localPath: raw.localPath,
      envFile: raw.envFile,
      createdAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
    })
  }
  for (const p of manualOnly) {
    const key = `${p.url}|${p.siteId}`
    if (seen.has(key))
      continue
    seen.add(key)
    merged.push({ ...p, source: 'saved' })
  }

  const preferredId = existing.activeId && merged.some(p => p.id === existing.activeId)
    ? existing.activeId
    : (snapshot.activeProfileId && merged.some(p => p.id === snapshot.activeProfileId)
    ? snapshot.activeProfileId
    : (merged[0]?.id ?? ''))

  const next: StoredProfiles = { activeId: preferredId, profiles: merged }
  saveProfiles(next)
  return next
}

export async function syncLocalAnalyticsProjects(forceRescan = false): Promise<{
  store: StoredProfiles
  snapshot: LocalDiscoverySnapshot
}> {
  await hydrateSecureProfiles()
  const snapshot = await fetchLocalDiscoverySnapshot(forceRescan)
  if (!snapshot.agentAvailable)
    return { store: loadProfiles(), snapshot }
  return { store: mergeDiscoveredProfiles(snapshot), snapshot }
}

export async function updateAnalyticsDiscoverySettings(input: {
  autoScan?: boolean
  scanRoots?: string[]
  refreshIntervalSec?: number
  resetRoots?: boolean
}): Promise<{ store: StoredProfiles, snapshot: LocalDiscoverySnapshot }> {
  const snapshot = await saveDesktopDiscoverySettings(input)
  const store = snapshot.agentAvailable ? mergeDiscoveredProfiles(snapshot) : loadProfiles()
  notifyOtherWindows({ type: 'hq:sync', reason: 'settings' })
  return { store, snapshot }
}

export function openAnalyticsSettings(pane?: string): boolean {
  return openNativeSettingsWindow('AnalyticsHQ', pane)
}

/** Start the Settings window hidden, where the host can. See preloadNativeSettingsWindow. */
export function preloadAnalyticsSettings(): Promise<boolean> {
  return preloadNativeSettingsWindow('AnalyticsHQ')
}

export function triggerHaptic(kind: 'selection' | 'success' | 'error' = 'selection'): void {
  try {
    const haptics = craftHandle()?.haptics
    if (!haptics)
      return
    if (kind === 'selection' && haptics.selection)
      haptics.selection()
    else if (kind === 'success' && haptics.notification)
      haptics.notification('success')
    else if (kind === 'error' && haptics.notification)
      haptics.notification('error')
  }
  catch {}
}

export function openExternalUrl(url: string): void {
  if (!isSafeExternalUrl(url))
    return
  try {
    const craft = craftHandle()
    if (craft?.browser?.open) {
      craft.browser.open(url)
      return
    }
    if (craft?.shell?.openExternal) {
      craft.shell.openExternal(url)
      return
    }
    if (typeof window !== 'undefined' && window.open)
      window.open(url, '_blank', 'noopener,noreferrer')
  }
  catch {}
}

export function readEventText(e: unknown): string {
  if (typeof e === 'string')
    return e
  const obj = e as {
    value?: string
    text?: string
    target?: { value?: string }
    nativeEvent?: { value?: string, text?: string }
  } | null
  return String(obj?.value ?? obj?.text ?? obj?.nativeEvent?.value ?? obj?.nativeEvent?.text ?? obj?.target?.value ?? '')
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
}

async function apiGet(
  host: string,
  path: string,
  readKey: string,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<{ ok: boolean, status: number, body: unknown }> {
  const res = await fetcher(`${host}${path}`, {
    headers: { Authorization: `Bearer ${readKey}`, Accept: 'application/json' },
    signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined,
  })
  const body = await res.json().catch(() => null)
  return { ok: res.ok, status: res.status, body }
}

export function parseUsageMeters(payload: unknown): AnalyticsUsageMeter[] {
  const rec = asRecord(payload)
  const list = Array.isArray(payload)
    ? payload
    : (Array.isArray(rec.meters) ? rec.meters : (Array.isArray(rec.usage) ? rec.usage : null))
  if (!list)
    return []
  return list.map((raw) => {
    const m = asRecord(raw)
    return {
      label: String(m.label ?? m.name ?? m.meter ?? m.key ?? 'Meter'),
      used: Number(m.used ?? m.current ?? 0) || 0,
      limit: m.limit != null ? Number(m.limit) : null,
    }
  })
}

export function extractConnectGrant(body: unknown): { readKey: string, siteId: string, name: string } | null {
  const rec = asRecord(body)
  const readKey = String(rec.readKey ?? rec.read_key ?? rec.token ?? '').trim()
  if (!readKey)
    return null
  const project = asRecord(rec.project)
  const siteId = String(rec.siteId ?? project.id ?? (typeof rec.project === 'string' ? rec.project : '') ?? 'default').trim() || 'default'
  const name = String(rec.siteName ?? project.name ?? rec.teamName ?? siteId).trim() || siteId
  return { readKey, siteId, name }
}

export async function verifyAndSaveKey(
  urlInput: string,
  siteId: string,
  readKey: string,
  name?: string,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<{ profile: AnalyticsProfile, usage: AnalyticsUsageMeter[] }> {
  const host = normalizeAnalyticsHost(urlInput)
  const site = siteId.trim()
  const key = readKey.trim()
  if (!site)
    throw new Error('Site ID is required.')
  if (!key)
    throw new Error('AnalyticsHQ read key is required.')
  const check = await apiGet(host, '/api/v1/usage', key, fetcher)
  if (!check.ok) {
    if (check.status === 401)
      throw new Error('AnalyticsHQ rejected that read key.')
    const errMsg = asRecord(check.body).error
    throw new Error(typeof errMsg === 'string' && errMsg ? errMsg : `Could not reach AnalyticsHQ (HTTP ${check.status}).`)
  }
  const profile = upsertProfile({ url: host, siteId: site, readKey: key, name })
  return { profile, usage: parseUsageMeters(check.body) }
}

export async function startBrowserConnect(
  urlInput: string,
  appLabel = 'AnalyticsHQ Native',
  fetcher: typeof fetch = globalThis.fetch,
): Promise<AnalyticsConnectSession> {
  const host = normalizeAnalyticsHost(urlInput)
  const res = await fetcher(`${host}/api/cli/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ app: appLabel }),
  })
  const body = asRecord(await res.json().catch(() => null))
  if (!res.ok || !body.code) {
    const errMsg = typeof body.error === 'string' ? body.error : ''
    throw new Error(errMsg || `Connect request failed (HTTP ${res.status}).`)
  }
  const code = String(body.code)
  const confirmCode = body.confirmCode ? String(body.confirmCode) : undefined
  return {
    host,
    code,
    confirmCode,
    approveUrl: String(body.approveUrl || `${host}/cli/connect?code=${encodeURIComponent(code)}`),
  }
}

export async function pollBrowserConnect(
  session: AnalyticsConnectSession,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<{ status: 'pending' | 'approved' | 'expired', profile?: AnalyticsProfile }> {
  const res = await fetcher(`${session.host}/api/cli/connect/${encodeURIComponent(session.code)}`, {
    headers: { Accept: 'application/json' },
  })
  const body = await res.json().catch(() => null)
  if (!res.ok)
    return { status: res.status === 404 || res.status === 410 ? 'expired' : 'pending' }
  const grant = extractConnectGrant(body)
  if (grant) {
    const profile = upsertProfile({
      url: session.host,
      siteId: grant.siteId,
      readKey: grant.readKey,
      name: grant.name,
    })
    return { status: 'approved', profile }
  }
  return { status: asRecord(body).status === 'expired' ? 'expired' : 'pending' }
}

function formatDeviceName(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s)
    return 'Unknown'
  const lower = s.toLowerCase()
  if (lower === 'desktop')
    return 'Desktop'
  if (lower === 'mobile')
    return 'Mobile'
  if (lower === 'tablet')
    return 'Tablet'
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function rateVital(metric: string, value: number | null): AnalyticsVitalRow['rating'] {
  if (value == null || !Number.isFinite(value))
    return 'none'
  const key = metric.trim().toUpperCase()
  if (key === 'LCP')
    return value <= 2500 ? 'good' : (value <= 4000 ? 'needs-improvement' : 'poor')
  if (key === 'INP')
    return value <= 200 ? 'good' : (value <= 500 ? 'needs-improvement' : 'poor')
  if (key === 'FID')
    return value <= 100 ? 'good' : (value <= 300 ? 'needs-improvement' : 'poor')
  if (key === 'CLS')
    return value <= 0.1 ? 'good' : (value <= 0.25 ? 'needs-improvement' : 'poor')
  if (key === 'FCP')
    return value <= 1800 ? 'good' : (value <= 3000 ? 'needs-improvement' : 'poor')
  if (key === 'TTFB')
    return value <= 800 ? 'good' : (value <= 1800 ? 'needs-improvement' : 'poor')
  return 'none'
}

export function abbreviateLocalPath(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed)
    return ''
  return trimmed.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~')
}

export function formatRegionLabel(code: string): { name: string, countryCode: string, flag: string } {
  const raw = String(code || '').trim()
  const parts = raw.split('-')
  const countryCode = (parts[0] || '').toUpperCase()
  const sub = parts.slice(1).join('-')
  const flag = /^[A-Z]{2}$/.test(countryCode) ? countryFlagEmoji(countryCode) : ''
  const name = sub && countryCode ? `${sub}, ${countryCode}` : (raw || 'Unknown')
  return { name, countryCode, flag }
}

export function formatCityLabel(code: string): { name: string, countryCode: string, flag: string } {
  const raw = String(code || '').trim()
  const colonIdx = raw.indexOf(':')
  if (colonIdx > 0) {
    const prefix = raw.slice(0, colonIdx)
    const cityName = raw.slice(colonIdx + 1).trim()
    const countryCode = prefix.split('-')[0]?.toUpperCase() || ''
    const flag = /^[A-Z]{2}$/.test(countryCode) ? countryFlagEmoji(countryCode) : ''
    const regionSuffix = prefix.includes('-') ? prefix.split('-')[1] : ''
    const label = regionSuffix ? `${cityName}, ${regionSuffix}` : (countryCode ? `${cityName}, ${countryCode}` : cityName)
    return { name: label || raw, countryCode, flag }
  }
  return { name: raw || 'Unknown', countryCode: '', flag: '' }
}

export function formatCurrencyMinor(minor: number): string {
  const amount = (Number(minor) || 0) / 100
  if (amount <= 0)
    return ''
  return amount >= 1000
    ? `$${Math.round(amount).toLocaleString('en-US')}`
    : `$${amount.toFixed(amount % 1 === 0 ? 0 : 2)}`
}

function parseSummaryBody(raw: unknown): AnalyticsSummary {
  const s = asRecord(raw)
  const prevRaw = s.previous ? asRecord(s.previous) : null
  const previous: AnalyticsPreviousKpis | null = prevRaw && (
    prevRaw.pageviews != null || prevRaw.visitors != null || prevRaw.sessions != null
  )
    ? {
        pageviews: Number(prevRaw.pageviews ?? 0) || 0,
        visitors: Number(prevRaw.visitors ?? 0) || 0,
        sessions: Number(prevRaw.sessions ?? 0) || 0,
        bounceRate: Number(prevRaw.bounceRate ?? 0) || 0,
        avgDurationSeconds: Number(prevRaw.avgDurationSeconds ?? 0) || 0,
      }
    : null

  const timeseries: AnalyticsSeriesPoint[] = Array.isArray(s.timeseries)
    ? s.timeseries.map((item) => {
        const r = asRecord(item)
        return {
          bucket: String(r.bucket ?? r.day ?? r.date ?? ''),
          pageviews: Number(r.pageviews ?? r.views ?? 0) || 0,
          visitors: Number(r.visitors ?? 0) || 0,
        }
      })
    : []

  const previousSeries: AnalyticsSeriesPoint[] = Array.isArray(s.previousSeries)
    ? s.previousSeries.map((item) => {
        const r = asRecord(item)
        return {
          bucket: String(r.bucket ?? r.day ?? r.date ?? ''),
          pageviews: Number(r.pageviews ?? r.views ?? 0) || 0,
          visitors: Number(r.visitors ?? 0) || 0,
        }
      })
    : []

  const topPages = Array.isArray(s.topPages)
    ? s.topPages.map((item) => {
        const r = asRecord(item)
        return {
          path: String(r.path ?? '/'),
          pageviews: Number(r.pageviews ?? r.views ?? 0) || 0,
          visitors: Number(r.visitors ?? 0) || 0,
        }
      })
    : []

  const entryPages = Array.isArray(s.entryPages)
    ? s.entryPages.map((item) => {
        const r = asRecord(item)
        return {
          path: String(r.path ?? '/'),
          entries: Number(r.entries ?? r.count ?? 0) || 0,
        }
      })
    : []

  const exitPages = Array.isArray(s.exitPages)
    ? s.exitPages.map((item) => {
        const r = asRecord(item)
        return {
          path: String(r.path ?? '/'),
          exits: Number(r.exits ?? r.count ?? 0) || 0,
        }
      })
    : []

  const referrers = Array.isArray(s.referrers)
    ? s.referrers.map((item) => {
        const r = asRecord(item)
        return {
          source: String(r.source ?? 'Direct'),
          pageviews: Number(r.pageviews ?? r.views ?? 0) || 0,
          visitors: Number(r.visitors ?? 0) || 0,
        }
      })
    : []

  const countries: AnalyticsCountryRow[] = Array.isArray(s.countries)
    ? s.countries.map((item) => {
        const r = asRecord(item)
        const code = String(r.code ?? r.country ?? '').toUpperCase()
        const count = Number(r.count ?? r.views ?? r.pageviews ?? 0) || 0
        return {
          code,
          name: String(r.name ?? code),
          flag: String(r.flag ?? countryFlagEmoji(code)),
          count,
          visitors: Number(r.visitors ?? count) || 0,
        }
      })
    : []

  const regions: AnalyticsGeoSubRow[] = Array.isArray(s.regions)
    ? s.regions.map((item) => {
        const r = asRecord(item)
        const code = String(r.code ?? r.region ?? '')
        const parsed = formatRegionLabel(code)
        const count = Number(r.count ?? r.views ?? 0) || 0
        return {
          code,
          name: String(r.name ?? parsed.name),
          countryCode: parsed.countryCode,
          flag: parsed.flag,
          count,
          visitors: Number(r.visitors ?? count) || 0,
        }
      }).filter(r => r.code)
    : []

  const cities: AnalyticsGeoSubRow[] = Array.isArray(s.cities)
    ? s.cities.map((item) => {
        const r = asRecord(item)
        const code = String(r.code ?? r.city ?? '')
        const parsed = formatCityLabel(code)
        const count = Number(r.count ?? r.views ?? 0) || 0
        return {
          code,
          name: String(r.name ?? parsed.name),
          countryCode: parsed.countryCode,
          flag: parsed.flag,
          count,
          visitors: Number(r.visitors ?? count) || 0,
        }
      }).filter(r => r.code)
    : []

  const devices = Array.isArray(s.devices)
    ? s.devices.map((item) => {
        const r = asRecord(item)
        return { device: formatDeviceName(r.device ?? r.name ?? r.device_type), count: Number(r.count ?? r.views ?? 0) || 0 }
      })
    : []

  const browsers = Array.isArray(s.browsers)
    ? s.browsers.map((item) => {
        const r = asRecord(item)
        return { browser: String(r.browser ?? r.name ?? 'Unknown'), count: Number(r.count ?? r.views ?? 0) || 0 }
      })
    : []

  const operatingSystems = Array.isArray(s.operatingSystems)
    ? s.operatingSystems.map((item) => {
        const r = asRecord(item)
        return { os: String(r.os ?? r.name ?? 'Unknown'), count: Number(r.count ?? r.views ?? 0) || 0 }
      })
    : []

  const utmSources = Array.isArray(s.utmSources)
    ? s.utmSources.map((item) => {
        const r = asRecord(item)
        return { source: String(r.source ?? r.name ?? r.utm_source ?? ''), count: Number(r.count ?? r.views ?? 0) || 0 }
      }).filter(r => r.source)
    : []

  const utmMediums = Array.isArray(s.utmMediums)
    ? s.utmMediums.map((item) => {
        const r = asRecord(item)
        return { medium: String(r.medium ?? r.name ?? r.utm_medium ?? ''), count: Number(r.count ?? r.views ?? 0) || 0 }
      }).filter(r => r.medium)
    : []

  const utmCampaigns = Array.isArray(s.utmCampaigns)
    ? s.utmCampaigns.map((item) => {
        const r = asRecord(item)
        return { campaign: String(r.campaign ?? r.name ?? r.utm_campaign ?? ''), count: Number(r.count ?? r.views ?? 0) || 0 }
      }).filter(r => r.campaign)
    : []

  const events = Array.isArray(s.events)
    ? s.events.map((item) => {
        const r = asRecord(item)
        return {
          name: String(r.name ?? ''),
          count: Number(r.count ?? r.events ?? 0) || 0,
          visitors: Number(r.visitors ?? 0) || 0,
        }
      }).filter(r => r.name)
    : []

  const totalVisitorsForGoals = Number(s.visitors ?? 0) || 0
  const goals = Array.isArray(s.goals)
    ? s.goals.map((item) => {
        const r = asRecord(item)
        const conversions = Number(r.conversions ?? 0) || 0
        const rawRate = Number(r.rate ?? 0) || 0
        const computedRate = rawRate > 0 ? rawRate : (totalVisitorsForGoals > 0 ? Math.round((conversions / totalVisitorsForGoals) * 1000) / 10 : 0)
        return {
          name: String(r.name ?? ''),
          conversions,
          rate: computedRate,
          revenueMinor: Number(r.revenueMinor ?? r.revenue_minor ?? 0) || 0,
        }
      }).filter(r => r.name)
    : []

  const mapVitalItem = (item: unknown): AnalyticsVitalRow => {
    const r = asRecord(item)
    const metric = String(r.metric ?? '')
    const value = r.value != null && Number.isFinite(Number(r.value)) ? Number(r.value) : null
    const explicitRating = r.rating === 'good' || r.rating === 'needs-improvement' || r.rating === 'poor' ? r.rating : null
    return {
      metric,
      value,
      samples: Number(r.samples ?? 0) || 0,
      rating: explicitRating ?? rateVital(metric, value),
    }
  }

  const vitals: AnalyticsVitalRow[] = Array.isArray(s.vitals)
    ? s.vitals.map(mapVitalItem).filter(r => r.metric)
    : []

  const vitalsByDevice: Record<string, AnalyticsVitalRow[]> = {}
  const rawVitalsByDevice = asRecord(s.vitalsByDevice)
  for (const [dev, list] of Object.entries(rawVitalsByDevice)) {
    if (Array.isArray(list)) {
      const mapped = list.map(mapVitalItem).filter(r => r.metric)
      if (mapped.length > 0)
        vitalsByDevice[dev.toLowerCase()] = mapped
    }
  }

  const liveRec = asRecord(s.live)
  const livePoints: AnalyticsLivePoint[] = Array.isArray(liveRec.points)
    ? liveRec.points.map((item) => {
        const r = asRecord(item)
        const at = Array.isArray(r.at) && r.at.length === 2
          ? [Number(r.at[0]), Number(r.at[1])] as [number, number]
          : undefined
        return {
          country: String(r.country ?? '').toUpperCase(),
          label: String(r.label ?? r.country ?? ''),
          visitors: Number(r.visitors ?? 0) || 0,
          at,
        }
      })
    : []

  const realtimeVisitors = Number(liveRec.activeVisitors ?? liveRec.current ?? s.realtimeVisitors ?? 0) || 0

  return {
    pageviews: Number(s.pageviews ?? 0) || 0,
    visitors: Number(s.visitors ?? 0) || 0,
    sessions: Number(s.sessions ?? 0) || 0,
    bounceRate: Number(s.bounceRate ?? 0) || 0,
    avgDurationSeconds: Number(s.avgDurationSeconds ?? 0) || 0,
    realtimeVisitors,
    previous,
    timeseries,
    previousSeries,
    topPages,
    entryPages,
    exitPages,
    referrers,
    countries,
    regions,
    cities,
    devices,
    browsers,
    operatingSystems,
    utmSources,
    utmMediums,
    utmCampaigns,
    events,
    goals,
    vitals,
    vitalsByDevice,
    live: {
      activeVisitors: realtimeVisitors,
      topPages: Array.isArray(liveRec.topPages)
        ? liveRec.topPages.map((p) => {
            const r = asRecord(p)
            return { path: String(r.path ?? '/'), visitors: Number(r.visitors ?? 0) || 0 }
          })
        : [],
      locations: Array.isArray(liveRec.locations)
        ? liveRec.locations.map((l) => {
            const r = asRecord(l)
            return { label: String(r.label ?? ''), country: String(r.country ?? '').toUpperCase(), visitors: Number(r.visitors ?? 0) || 0 }
          })
        : [],
      points: livePoints,
      updatedAt: typeof liveRec.updatedAt === 'string' ? liveRec.updatedAt : undefined,
    },
  }
}

export function loadCachedSnapshot(profileId: string, range: AnalyticsRange): CachedDashboardSnapshot | null {
  try {
    const raw = readCraftStorage(`${SNAPSHOT_PREFIX}${profileId}.${range}`)
    if (!raw)
      return null
    const parsed = JSON.parse(raw) as Partial<CachedDashboardSnapshot>
    if (!parsed || !parsed.summary)
      return null
    return {
      summary: parsed.summary,
      usage: Array.isArray(parsed.usage) ? parsed.usage : [],
      fetchedAt: String(parsed.fetchedAt || ''),
      cached: true,
    }
  }
  catch {
    return null
  }
}

function saveCachedSnapshot(profileId: string, range: AnalyticsRange, snapshot: CachedDashboardSnapshot): void {
  try {
    writeCraftStorage(`${SNAPSHOT_PREFIX}${profileId}.${range}`, JSON.stringify(snapshot))
    const snapApi = craftHandle()?.snapshots
    if (typeof snapApi?.save === 'function')
      void snapApi.save(`${profileId}.${range}`, snapshot)
  }
  catch {}
}

export interface CustomDateWindow {
  from: string
  to: string
  label: string
}

function formatShortDate(date: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${months[date.getMonth()]} ${date.getDate()}`
}

export function buildCustomWindowPreset(preset: '14d' | '60d' | 'month', now = new Date()): CustomDateWindow {
  const end = new Date(now.getTime())
  const start = new Date(now.getTime())
  if (preset === 'month') {
    start.setDate(1)
    start.setHours(0, 0, 0, 0)
  }
  else {
    const days = preset === '60d' ? 60 : 14
    start.setTime(end.getTime() - days * 86_400_000)
  }
  const isoDate = (d: Date) => d.toISOString().slice(0, 10)
  return {
    from: isoDate(start),
    to: isoDate(end),
    label: preset === 'month' ? 'This Month' : (preset === '60d' ? 'Last 60d' : 'Last 14d'),
  }
}

export function parseCustomDateWindow(fromInput: string, toInput: string): CustomDateWindow | null {
  const fromStr = String(fromInput || '').trim()
  const toStr = String(toInput || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromStr) || !/^\d{4}-\d{2}-\d{2}$/.test(toStr))
    return null
  const fromDate = new Date(`${fromStr}T00:00:00Z`)
  const toDate = new Date(`${toStr}T23:59:59Z`)
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()))
    return null
  if (fromDate.getTime() >= toDate.getTime())
    return null
  return {
    from: fromStr,
    to: toStr,
    label: `${formatShortDate(fromDate)} - ${formatShortDate(toDate)}`,
  }
}

export async function fetchAnalyticsDashboard(
  profile: AnalyticsProfile,
  range: AnalyticsRange = '7d',
  fetcher: typeof fetch = globalThis.fetch,
  customWindow?: CustomDateWindow | null,
): Promise<CachedDashboardSnapshot> {
  let from: Date
  let to: Date
  if (customWindow) {
    from = new Date(`${customWindow.from}T00:00:00Z`)
    to = new Date(`${customWindow.to}T23:59:59Z`)
  }
  else {
    const days = range === '24h' ? 1 : range === '30d' ? 30 : range === '90d' ? 90 : 7
    const spanMs = days * 86_400_000
    to = new Date()
    from = new Date(to.getTime() - spanMs)
  }
  const qs = `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`
  const [usageRes, summaryRes] = await Promise.all([
    apiGet(profile.url, '/api/v1/usage', profile.readKey, fetcher),
    apiGet(profile.url, `/api/v1/sites/${encodeURIComponent(profile.siteId)}/summary?${qs}`, profile.readKey, fetcher).catch(() => ({ ok: false, status: 0, body: null })),
  ])
  if (!usageRes.ok) {
    if (usageRes.status === 401)
      throw new Error('Read key was rejected. Re-authenticate in Settings.')
    const errMsg = asRecord(usageRes.body).error
    throw new Error(typeof errMsg === 'string' && errMsg ? errMsg : `AnalyticsHQ returned HTTP ${usageRes.status}.`)
  }
  if (!summaryRes.ok && summaryRes.status === 401)
    throw new Error('Read key is not authorized for this site.')

  const result: CachedDashboardSnapshot = {
    summary: summaryRes.ok && summaryRes.body ? parseSummaryBody(summaryRes.body) : emptyAnalyticsSummary(),
    usage: parseUsageMeters(usageRes.body),
    fetchedAt: new Date().toLocaleTimeString(),
    cached: false,
  }
  if (!customWindow)
    saveCachedSnapshot(profile.id, range, result)
  return result
}

export interface PortfolioSiteRow {
  profile: AnalyticsProfile
  summary: AnalyticsSummary
  fetchedAt: string
  error: string
  color: string
  pvDelta: { label: string, positive: boolean, neutral: boolean }
  sparkLine: string
  sparkArea: string
  vitalsPassing: number
  vitalsTotal: number
}

export async function fetchPortfolioSummaries(
  profiles: readonly AnalyticsProfile[],
  range: AnalyticsRange,
  fetcher: typeof fetch = globalThis.fetch,
  customWindow?: CustomDateWindow | null,
  concurrency = 3,
): Promise<PortfolioSiteRow[]> {
  const results: PortfolioSiteRow[] = new Array(profiles.length)
  let cursor = 0
  async function worker(): Promise<void> {
    while (cursor < profiles.length) {
      const idx = cursor++
      const p = profiles[idx]
      const color = siteIdentityColor(p.id || p.name)
      if (!p.readKey) {
        results[idx] = {
          profile: p,
          summary: emptyAnalyticsSummary(),
          fetchedAt: '',
          error: 'No read key configured',
          color,
          pvDelta: { label: '', positive: true, neutral: true },
          sparkLine: '',
          sparkArea: '',
          vitalsPassing: 0,
          vitalsTotal: 0,
        }
        continue
      }
      try {
        const snap = await fetchAnalyticsDashboard(p, range, fetcher, customWindow)
        const s = snap.summary
        const spark = buildLiveSparkline(s.timeseries.map(pt => pt.pageviews), 108, 28)
        const measuredVitals = s.vitals.filter(v => v.value != null)
        results[idx] = {
          profile: p,
          summary: s,
          fetchedAt: snap.fetchedAt,
          error: '',
          color,
          pvDelta: formatDelta(s.pageviews, s.previous?.pageviews),
          sparkLine: spark.linePath,
          sparkArea: spark.areaPath,
          vitalsPassing: measuredVitals.filter(v => v.rating === 'good').length,
          vitalsTotal: measuredVitals.length,
        }
      }
      catch (err) {
        const cached = !customWindow ? loadCachedSnapshot(p.id, range) : null
        const s = cached?.summary ?? emptyAnalyticsSummary()
        const spark = buildLiveSparkline(s.timeseries.map(pt => pt.pageviews), 108, 28)
        results[idx] = {
          profile: p,
          summary: s,
          fetchedAt: cached?.fetchedAt ?? '',
          error: err instanceof Error ? err.message : 'Unable to sync',
          color,
          pvDelta: formatDelta(s.pageviews, s.previous?.pageviews),
          sparkLine: spark.linePath,
          sparkArea: spark.areaPath,
          vitalsPassing: 0,
          vitalsTotal: 0,
        }
      }
    }
  }
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, profiles.length)) }, () => worker())
  await Promise.all(workers)
  return results
}

export function buildPortfolioMarkdownReport(rows: readonly PortfolioSiteRow[], rangeLabel: string): string {
  const totalViews = rows.reduce((acc, r) => acc + r.summary.pageviews, 0)
  const totalVisitors = rows.reduce((acc, r) => acc + r.summary.visitors, 0)
  const totalLive = rows.reduce((acc, r) => acc + r.summary.realtimeVisitors, 0)
  const lines = [
    `## AnalyticsHQ Portfolio (${rangeLabel})`,
    '',
    `- **Sites**: ${rows.length}`,
    `- **Live Now**: ${formatCount(totalLive)}`,
    `- **Total Pageviews**: ${formatCount(totalViews)}`,
    `- **Total Visitors**: ${formatCount(totalVisitors)}`,
    '',
    '| Site | Live | Pageviews | Visitors | Bounce | Trend |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(r => `| ${r.profile.name} | ${formatCount(r.summary.realtimeVisitors)} | ${formatCount(r.summary.pageviews)} | ${formatCount(r.summary.visitors)} | ${Math.round(r.summary.bounceRate)}% | ${r.pvDelta.label || '-'} |`),
  ]
  return lines.join('\n')
}

/**
 * Subscribe to the read-key authenticated SSE live stream `/api/v1/sites/{siteId}/live`.
 * Returns a stop function. Falls back gracefully if EventSource is unavailable.
 */
export function subscribeLiveStream(
  profile: AnalyticsProfile,
  onTick: (live: AnalyticsLiveSnapshot) => void,
): () => void {
  try {
    const ES = (globalThis as unknown as { EventSource?: new (url: string, init?: { headers?: Record<string, string> }) => {
      onmessage: ((_e: { data: string }) => void) | null
      onerror: (() => void) | null
      close: () => void
    } }).EventSource
    if (!ES)
      return () => {}
    const url = `${profile.url}/api/v1/sites/${encodeURIComponent(profile.siteId)}/live`
    const source = new ES(url, { headers: { Authorization: `Bearer ${profile.readKey}` } })
    source.onmessage = (ev) => {
      try {
        const parsed = asRecord(JSON.parse(ev.data))
        const activeVisitors = Number(parsed.activeVisitors ?? parsed.visitors ?? 0) || 0
        const topPages = Array.isArray(parsed.topPages)
          ? parsed.topPages.map((p) => {
              const r = asRecord(p)
              return { path: String(r.path ?? '/'), visitors: Number(r.visitors ?? 0) || 0 }
            })
          : []
        const locations = Array.isArray(parsed.locations)
          ? parsed.locations.map((l) => {
              const r = asRecord(l)
              return { label: String(r.label ?? ''), country: String(r.country ?? '').toUpperCase(), visitors: Number(r.visitors ?? 0) || 0 }
            })
          : []
        const points: AnalyticsLivePoint[] = Array.isArray(parsed.points)
          ? parsed.points.map((pt) => {
              const r = asRecord(pt)
              const at = Array.isArray(r.at) && r.at.length === 2
                ? [Number(r.at[0]), Number(r.at[1])] as [number, number]
                : undefined
              return {
                country: String(r.country ?? '').toUpperCase(),
                label: String(r.label ?? r.country ?? ''),
                visitors: Number(r.visitors ?? 0) || 0,
                at,
              }
            })
          : []
        onTick({ activeVisitors, topPages, locations, points, updatedAt: new Date().toLocaleTimeString() })
      }
      catch {}
    }
    return () => {
      try { source.close() }
      catch {}
    }
  }
  catch {
    return () => {}
  }
}

export function parseDeepLinkOrQr(raw: string): { kind: 'connect', url: string, siteId: string, readKey: string, name?: string } | { kind: 'site', siteId: string } | null {
  const trimmed = String(raw || '').trim()
  if (!trimmed)
    return null
  // JSON QR payload: { url, siteId, readKey, name? }
  if (trimmed.startsWith('{')) {
    try {
      const obj = asRecord(JSON.parse(trimmed))
      const siteId = String(obj.siteId ?? obj.site ?? '').trim()
      const readKey = String(obj.readKey ?? obj.key ?? '').trim()
      const url = String(obj.url ?? obj.host ?? DEFAULT_ANALYTICS_URL).trim()
      if (siteId && readKey)
        return { kind: 'connect', url, siteId, readKey, name: obj.name ? String(obj.name) : undefined }
    }
    catch {}
  }
  // URL scheme: analyticshq://site/{siteId} or analyticshq://connect?host=...&site=...&key=...
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'analyticshq:') {
      const hostAction = (parsed.hostname || parsed.pathname.replace(/^\/+/, '')).toLowerCase()
      if (hostAction === 'connect') {
        const siteId = (parsed.searchParams.get('site') || parsed.searchParams.get('siteId') || '').trim()
        const readKey = (parsed.searchParams.get('key') || parsed.searchParams.get('readKey') || '').trim()
        const url = (parsed.searchParams.get('host') || parsed.searchParams.get('url') || DEFAULT_ANALYTICS_URL).trim()
        const name = parsed.searchParams.get('name')?.trim() || undefined
        if (siteId && readKey)
          return { kind: 'connect', url, siteId, readKey, name }
      }
      if (hostAction === 'site') {
        const siteId = parsed.pathname.replace(/^\/+/, '').trim()
        if (siteId)
          return { kind: 'site', siteId }
      }
    }
  }
  catch {}
  return null
}

export async function exportSummaryCsv(profile: AnalyticsProfile, range: AnalyticsRange, summary: AnalyticsSummary): Promise<boolean> {
  const esc = (v: string | number): string => {
    const s = String(v ?? '')
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  const lines: string[] = [
    `AnalyticsHQ Export,${esc(profile.name)},${range}`,
    '',
    'Metric,Value',
    `Pageviews,${summary.pageviews}`,
    `Unique Visitors,${summary.visitors}`,
    `Sessions,${summary.sessions}`,
    `Bounce Rate %,${Math.round(summary.bounceRate)}`,
    `Avg Duration (s),${Math.round(summary.avgDurationSeconds)}`,
    '',
    'Bucket,Pageviews,Visitors',
    ...summary.timeseries.map(pt => `${esc(pt.bucket)},${pt.pageviews},${pt.visitors}`),
    '',
    'Top Page,Pageviews,Visitors',
    ...summary.topPages.map(p => `${esc(p.path)},${p.pageviews},${p.visitors}`),
    ...(summary.entryPages.length > 0
      ? ['', 'Entry Page,Entries', ...summary.entryPages.map(p => `${esc(p.path)},${p.entries}`)]
      : []),
    ...(summary.exitPages.length > 0
      ? ['', 'Exit Page,Exits', ...summary.exitPages.map(p => `${esc(p.path)},${p.exits}`)]
      : []),
    '',
    'Referrer,Pageviews,Visitors',
    ...summary.referrers.map(r => `${esc(r.source)},${r.pageviews},${r.visitors}`),
    '',
    'Country,Code,Pageviews,Visitors',
    ...summary.countries.map(c => `${esc(c.name)},${esc(c.code)},${c.count},${c.visitors}`),
    ...(summary.regions.length > 0
      ? ['', 'Region,Code,Pageviews,Visitors', ...summary.regions.map(r => `${esc(r.name)},${esc(r.code)},${r.count},${r.visitors}`)]
      : []),
    ...(summary.cities.length > 0
      ? ['', 'City,Code,Pageviews,Visitors', ...summary.cities.map(c => `${esc(c.name)},${esc(c.code)},${c.count},${c.visitors}`)]
      : []),
    ...(summary.vitals.length > 0
      ? ['', 'Core Web Vital,p75 Value,Samples,Rating', ...summary.vitals.map(v => `${esc(v.metric)},${esc(formatVitalValue(v.metric, v.value))},${v.samples},${v.rating}`)]
      : []),
  ]
  return exportNativeFile(`analyticshq-${profile.siteId}-${range}.csv`, lines.join('\r\n'), 'text/csv')
}

export async function exportSummaryJson(profile: AnalyticsProfile, range: AnalyticsRange, summary: AnalyticsSummary): Promise<boolean> {
  const payload = {
    exportedAt: new Date().toISOString(),
    site: { id: profile.siteId, name: profile.name, url: profile.url },
    range,
    summary,
  }
  return exportNativeFile(`analyticshq-${profile.siteId}-${range}.json`, JSON.stringify(payload, null, 2), 'application/json')
}

export function formatPagesPerSession(pageviews: number, sessions: number): string {
  if (!sessions || sessions <= 0)
    return '0'
  const ratio = pageviews / sessions
  return ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1)
}

export function buildMarkdownReport(profile: AnalyticsProfile, range: AnalyticsRange, summary: AnalyticsSummary): string {
  const lines: string[] = [
    `## ${profile.name} (${range})`,
    '',
    `- **Pageviews**: ${formatCountWithUnit(summary.pageviews, 'pageview')}`,
    `- **Unique Visitors**: ${formatCountWithUnit(summary.visitors, 'visitor')}`,
    `- **Sessions**: ${formatCountWithUnit(summary.sessions, 'session')} (${formatPagesPerSession(summary.pageviews, summary.sessions)} pages/session)`,
    `- **Bounce Rate**: ${Math.round(summary.bounceRate)}% · **Avg Duration**: ${formatDuration(summary.avgDurationSeconds)}`,
  ]
  if (summary.topPages.length > 0) {
    lines.push('', '### Top Pages', '| Path | Pageviews | Visitors |', '| --- | ---: | ---: |')
    for (const p of summary.topPages.slice(0, 5))
      lines.push(`| \`${p.path}\` | ${formatCount(p.pageviews)} | ${formatCount(p.visitors)} |`)
  }
  if (summary.countries.length > 0) {
    lines.push('', '### Top Countries')
    for (const c of summary.countries.slice(0, 5))
      lines.push(`- ${(c.flag ? `${c.flag} ` : '')}${friendlyCountryName(c.code, c.name)}: ${formatCountWithUnit(c.count, 'pageview')}`)
  }
  lines.push('', `Dashboard: ${profile.url}/dashboard?site=${encodeURIComponent(profile.siteId)}`)
  return lines.join('\n')
}

export function formatCount(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000)
    return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return Math.round(count) === 1 ? singular : (plural ?? `${singular}s`)
}

export function formatCountWithUnit(count: number, singular: string, plural?: string): string {
  return `${formatCount(count)} ${pluralize(count, singular, plural)}`
}

const SITE_IDENTITY_PALETTE = [
  '#38bdf8',
  '#34d399',
  '#a78bfa',
  '#f59e0b',
  '#fb7185',
  '#2dd4bf',
  '#60a5fa',
  '#818cf8',
] as const

const REFERRER_NON_DOMAINS = new Set(['direct', '(direct)', 'none', '(none)', 'unknown', 'internal', 'self', 'email', 'newsletter', 'other'])
const REFERRER_BRAND_COLORS: Record<string, string> = {
  'github.com': '#24292f',
  'google.com': '#2563eb',
  'x.com': '#0f172a',
  'twitter.com': '#0ea5e9',
  't.co': '#0f172a',
  'reddit.com': '#ea580c',
  'news.ycombinator.com': '#f97316',
  'linkedin.com': '#0a66c2',
  'youtube.com': '#dc2626',
  'facebook.com': '#1877f2',
  'instagram.com': '#e11d48',
  'producthunt.com': '#da552f',
  'bing.com': '#0284c7',
  'duckduckgo.com': '#de5833',
  'chatgpt.com': '#10a37f',
  'openai.com': '#10a37f',
  'claude.ai': '#d97706',
  'perplexity.ai': '#0d9488',
  'substack.com': '#ff6719',
  'medium.com': '#111827',
  'stackoverflow.com': '#f48024',
  'npmjs.com': '#cb3837',
  'discord.com': '#5865f2',
  'slack.com': '#4a154b',
  'bsky.app': '#0285ff',
  'stripe.com': '#635bff',
  'cloudflare.com': '#f38020',
}

export function extractReferrerDomain(source: string | null | undefined): string | null {
  let raw = String(source ?? '').trim().toLowerCase()
  if (!raw || REFERRER_NON_DOMAINS.has(raw))
    return null
  if (raw.includes('://')) {
    try { raw = new URL(raw).hostname.toLowerCase() }
    catch { return null }
  }
  else {
    raw = (raw.split(/[/?#]/, 1)[0] || '').replace(/:\d+$/, '')
  }
  raw = raw.replace(/^www\./, '').replace(/\.$/, '')
  if (!raw || raw.length > 253 || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(raw) || raw.includes(':'))
    return null
  if (raw === 'localhost' || raw.endsWith('.local') || raw.endsWith('.internal'))
    return null
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(raw) ? raw : null
}

export function referrerFaviconUrl(siteUrl: string | undefined, source: string | null | undefined): string {
  const domain = extractReferrerDomain(source)
  if (!domain)
    return ''
  const qs = `domain=${encodeURIComponent(domain)}&format=raster`
  if (isLocalDesktopAgentAvailable())
    return `/__desktop/favicon?${qs}`
  const base = normalizeAnalyticsHost(siteUrl || DEFAULT_ANALYTICS_URL)
  return `${base}/api/favicon?${qs}`
}

export function referrerBrandColor(source: string | null | undefined): string {
  const domain = extractReferrerDomain(source)
  if (!domain)
    return '#64748b'
  if (REFERRER_BRAND_COLORS[domain])
    return REFERRER_BRAND_COLORS[domain]
  const parts = domain.split('.')
  if (parts.length > 2) {
    const apex = parts.slice(-2).join('.')
    if (REFERRER_BRAND_COLORS[apex])
      return REFERRER_BRAND_COLORS[apex]
  }
  return siteIdentityColor(domain)
}

export function referrerInitial(source: string | null | undefined): string {
  const domain = extractReferrerDomain(source)
  const text = domain || String(source || '').trim()
  const ch = text.replace(/[^a-z0-9]/gi, '').charAt(0).toUpperCase()
  return ch || '?'
}

export function siteIdentityColor(seed: string): string {
  const text = String(seed || '').trim()
  if (!text)
    return SITE_IDENTITY_PALETTE[0]
  let hash = 0
  for (let i = 0; i < text.length; i++)
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0
  return SITE_IDENTITY_PALETTE[Math.abs(hash) % SITE_IDENTITY_PALETTE.length]
}

export function deviceSymbol(device: string): string {
  const lower = String(device || '').toLowerCase()
  if (lower.includes('mobile') || lower.includes('phone'))
    return 'iphone'
  if (lower.includes('tablet') || lower.includes('ipad'))
    return 'ipad'
  if (lower.includes('tv'))
    return 'tv'
  return 'desktopcomputer'
}

export function friendlyCountryName(code: string, rawName?: string): string {
  const upper = String(code || '').toUpperCase()
  const name = String(rawName || '').trim()
  if (upper === 'US' && (!name || name === 'United States of America' || name === 'US'))
    return 'United States'
  if (upper === 'GB' && (!name || name === 'GB'))
    return 'United Kingdom'
  if (!name || name === 'Unknown')
    return upper && upper !== 'UNKNOWN' ? upper : 'Unknown'
  return name
}

const COUNTRY_REGION_MAP: Record<string, string> = {
  // North America
  US: 'North America', CA: 'North America', MX: 'North America', GT: 'North America', BZ: 'North America',
  HN: 'North America', SV: 'North America', NI: 'North America', CR: 'North America', PA: 'North America',
  CU: 'North America', JM: 'North America', HT: 'North America', DO: 'North America', BS: 'North America',
  PR: 'North America', TT: 'North America', BB: 'North America', GL: 'North America',
  // South America
  BR: 'South America', AR: 'South America', CL: 'South America', CO: 'South America', PE: 'South America',
  VE: 'South America', EC: 'South America', BO: 'South America', PY: 'South America', UY: 'South America',
  GY: 'South America', SR: 'South America', FK: 'South America',
  // Europe
  GB: 'Europe', IE: 'Europe', FR: 'Europe', DE: 'Europe', NL: 'Europe', BE: 'Europe', LU: 'Europe',
  CH: 'Europe', AT: 'Europe', ES: 'Europe', PT: 'Europe', IT: 'Europe', SE: 'Europe', NO: 'Europe',
  DK: 'Europe', FI: 'Europe', IS: 'Europe', PL: 'Europe', CZ: 'Europe', SK: 'Europe', HU: 'Europe',
  RO: 'Europe', BG: 'Europe', GR: 'Europe', HR: 'Europe', SI: 'Europe', RS: 'Europe', BA: 'Europe',
  ME: 'Europe', MK: 'Europe', AL: 'Europe', UA: 'Europe', BY: 'Europe', MD: 'Europe', LT: 'Europe',
  LV: 'Europe', EE: 'Europe', RU: 'Europe', CY: 'Europe', MT: 'Europe',
  // Asia & Middle East
  CN: 'Asia', JP: 'Asia', KR: 'Asia', KP: 'Asia', TW: 'Asia', HK: 'Asia', MO: 'Asia', MN: 'Asia',
  IN: 'Asia', PK: 'Asia', BD: 'Asia', LK: 'Asia', NP: 'Asia', BT: 'Asia', MM: 'Asia', TH: 'Asia',
  VN: 'Asia', LA: 'Asia', KH: 'Asia', MY: 'Asia', SG: 'Asia', ID: 'Asia', PH: 'Asia', BN: 'Asia',
  TL: 'Asia', KZ: 'Asia', UZ: 'Asia', TM: 'Asia', KG: 'Asia', TJ: 'Asia', AF: 'Asia', IR: 'Asia',
  IQ: 'Asia', SY: 'Asia', TR: 'Asia', IL: 'Asia', PS: 'Asia', JO: 'Asia', LB: 'Asia', SA: 'Asia',
  AE: 'Asia', QA: 'Asia', KW: 'Asia', BH: 'Asia', OM: 'Asia', YE: 'Asia', GE: 'Asia', AM: 'Asia', AZ: 'Asia',
  // Oceania
  AU: 'Oceania', NZ: 'Oceania', PG: 'Oceania', FJ: 'Oceania', NC: 'Oceania', SB: 'Oceania', VU: 'Oceania',
  // Africa
  ZA: 'Africa', EG: 'Africa', NG: 'Africa', KE: 'Africa', MA: 'Africa', DZ: 'Africa', TN: 'Africa',
  GH: 'Africa', ET: 'Africa', TZ: 'Africa', UG: 'Africa', SN: 'Africa', CI: 'Africa', CM: 'Africa',
  AO: 'Africa', MZ: 'Africa', ZW: 'Africa', BW: 'Africa', NA: 'Africa', ZM: 'Africa', MW: 'Africa',
  MG: 'Africa', CD: 'Africa', CG: 'Africa', SD: 'Africa', SS: 'Africa', LY: 'Africa', ML: 'Africa',
  NE: 'Africa', TD: 'Africa', BF: 'Africa', BJ: 'Africa', TG: 'Africa', GN: 'Africa', SL: 'Africa',
  LR: 'Africa', MR: 'Africa', SO: 'Africa', RW: 'Africa', BI: 'Africa', GA: 'Africa', GQ: 'Africa',
}

const REGION_COLORS: Record<string, string> = {
  'North America': '#4f46e5',
  Europe: '#2563eb',
  Asia: '#0d9488',
  'South America': '#10b981',
  Oceania: '#0284c7',
  Africa: '#d97706',
  Other: '#64748b',
}

export interface AnalyticsRegionSummary {
  region: string
  count: number
  visitors: number
  countries: number
  sharePct: number
  color: string
}

export function regionForCountry(code: string): string {
  return COUNTRY_REGION_MAP[String(code || '').toUpperCase()] ?? 'Other'
}

export function groupCountriesByRegion(countries: readonly AnalyticsCountryRow[]): AnalyticsRegionSummary[] {
  const buckets = new Map<string, { count: number, visitors: number, countries: number }>()
  let total = 0
  for (const c of countries) {
    if (c.count <= 0)
      continue
    const region = regionForCountry(c.code)
    const entry = buckets.get(region) ?? { count: 0, visitors: 0, countries: 0 }
    entry.count += c.count
    entry.visitors += c.visitors
    entry.countries += 1
    buckets.set(region, entry)
    total += c.count
  }
  if (total <= 0)
    return []
  return Array.from(buckets.entries())
    .map(([region, stats]) => ({
      region,
      count: stats.count,
      visitors: stats.visitors,
      countries: stats.countries,
      sharePct: Math.round((stats.count / total) * 1000) / 10,
      color: REGION_COLORS[region] ?? '#64748b',
    }))
    .sort((a, b) => b.count - a.count)
}

export function formatDuration(seconds: number): string {
  const sec = Math.max(0, Math.round(seconds || 0))
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return min > 0 ? `${min}m ${rem}s` : `${rem}s`
}

export function formatDelta(
  current: number,
  previous: number | null | undefined,
  invertPolarity = false,
): { label: string, positive: boolean, neutral: boolean } {
  if (previous == null || previous <= 0)
    return { label: '', positive: true, neutral: true }
  const diff = Math.round(((current - previous) / previous) * 100)
  if (diff === 0)
    return { label: '0%', positive: true, neutral: true }
  return {
    label: `${diff > 0 ? '+' : ''}${diff}%`,
    positive: invertPolarity ? diff < 0 : diff > 0,
    neutral: false,
  }
}

export function formatVitalValue(metric: string, value: number | null): string {
  if (value == null)
    return 'No data'
  if (metric === 'CLS')
    return value.toFixed(3)
  if (value >= 1000)
    return `${(value / 1000).toFixed(2)}s`
  return `${Math.round(value)}ms`
}

export interface VitalMetadata {
  metric: string
  fullName: string
  description: string
  goodLabel: string
  poorLabel: string
  goodZonePct: number
  warnZonePct: number
  poorZonePct: number
  markerPct: number | null
}

const VITAL_SPECS: Record<string, { fullName: string, description: string, good: number, poor: number, cap: number, goodLabel: string, poorLabel: string }> = {
  LCP: {
    fullName: 'Largest Contentful Paint',
    description: 'Loading speed of the primary viewport element',
    good: 2500,
    poor: 4000,
    cap: 5500,
    goodLabel: '<= 2.5s',
    poorLabel: '> 4.0s',
  },
  INP: {
    fullName: 'Interaction to Next Paint',
    description: 'Responsiveness to user clicks, taps, and keys',
    good: 200,
    poor: 500,
    cap: 750,
    goodLabel: '<= 200ms',
    poorLabel: '> 500ms',
  },
  CLS: {
    fullName: 'Cumulative Layout Shift',
    description: 'Visual stability while the page renders',
    good: 0.1,
    poor: 0.25,
    cap: 0.4,
    goodLabel: '<= 0.10',
    poorLabel: '> 0.25',
  },
  FCP: {
    fullName: 'First Contentful Paint',
    description: 'Time until the first text or image paints',
    good: 1800,
    poor: 3000,
    cap: 4500,
    goodLabel: '<= 1.8s',
    poorLabel: '> 3.0s',
  },
  TTFB: {
    fullName: 'Time to First Byte',
    description: 'Server and network latency to the first byte',
    good: 800,
    poor: 1800,
    cap: 2800,
    goodLabel: '<= 800ms',
    poorLabel: '> 1.8s',
  },
}

export function vitalMeta(metric: string, value: number | null): VitalMetadata {
  const key = String(metric || '').toUpperCase()
  const spec = VITAL_SPECS[key]
  if (!spec) {
    return {
      metric: key || metric,
      fullName: key || metric,
      description: 'Real-user 75th percentile performance sample',
      goodLabel: 'Good',
      poorLabel: 'Poor',
      goodZonePct: 45,
      warnZonePct: 30,
      poorZonePct: 25,
      markerPct: value == null ? null : 50,
    }
  }
  const goodZonePct = Math.round((spec.good / spec.cap) * 100)
  const warnZonePct = Math.round(((spec.poor - spec.good) / spec.cap) * 100)
  const poorZonePct = Math.max(10, 100 - goodZonePct - warnZonePct)
  const markerPct = value == null
    ? null
    : Math.max(2, Math.min(98, Math.round((Math.max(0, value) / spec.cap) * 100)))
  return {
    metric: key,
    fullName: spec.fullName,
    description: spec.description,
    goodLabel: spec.goodLabel,
    poorLabel: spec.poorLabel,
    goodZonePct,
    warnZonePct,
    poorZonePct,
    markerPct,
  }
}

export function vitalOptimizationTip(metric: string, rating: string): string {
  if (rating !== 'needs-improvement' && rating !== 'poor')
    return ''
  const key = String(metric || '').toUpperCase()
  if (key === 'LCP')
    return 'Preload the hero image with fetchpriority="high", inline critical CSS, and cache HTML near visitors.'
  if (key === 'INP')
    return 'Break up long main-thread tasks, defer non-essential scripts, and yield before heavy DOM updates.'
  if (key === 'CLS')
    return 'Set explicit width/height on images and embeds, and reserve space for banners and web fonts.'
  if (key === 'FCP')
    return 'Trim render-blocking CSS/JS in <head>, preconnect critical origins, and serve compressed responses.'
  if (key === 'TTFB')
    return 'Cache HTML at the edge, tune slow database queries, and enable HTTP/2 or HTTP/3 keep-alive.'
  return 'Inspect slow routes in the web dashboard to narrow down the regression.'
}

export function buildVitalsMarkdownReport(
  profile: AnalyticsProfile,
  range: AnalyticsRange,
  deviceLabel: string,
  vitals: readonly AnalyticsVitalRow[],
): string {
  const lines = [
    `## ${profile.name} Core Web Vitals (${range}, ${deviceLabel})`,
    '',
  ]
  if (vitals.length === 0) {
    lines.push('No Core Web Vitals samples recorded in this window.')
  }
  else {
    lines.push('| Metric | p75 | Rating | Samples |')
    lines.push('| --- | ---: | --- | ---: |')
    for (const v of vitals) {
      lines.push(`| ${v.metric} | ${formatVitalValue(v.metric, v.value)} | ${v.rating} | ${formatCount(v.samples)} |`)
    }
    const actionItems = vitals
      .map(v => ({ metric: v.metric, tip: vitalOptimizationTip(v.metric, v.rating) }))
      .filter(item => item.tip.length > 0)
    if (actionItems.length > 0) {
      lines.push('')
      lines.push('### Recommended Fixes')
      for (const item of actionItems)
        lines.push(`- **${item.metric}**: ${item.tip}`)
    }
  }
  lines.push('')
  lines.push(`Dashboard: ${profile.url}/dashboard?site=${encodeURIComponent(profile.siteId)}`)
  return lines.join('\n')
}

export interface LiveSparklinePoint {
  index: number
  value: number
  x: number
  y: number
}

export function buildLiveSparkline(
  values: readonly number[],
  width = 148,
  height = 34,
): { linePath: string, areaPath: string, lastX: number, lastY: number, maxVal: number, points: LiveSparklinePoint[] } {
  const pts = values.length > 0 ? values : [0]
  const padX = 4
  const padY = 5
  const plotW = Math.max(10, width - padX * 2)
  const plotH = Math.max(8, height - padY * 2)
  const maxVal = Math.max(1, ...pts)
  const denom = Math.max(1, pts.length - 1)
  const coords: LiveSparklinePoint[] = pts.map((v, i) => {
    const x = pts.length === 1 ? width - padX : padX + (i / denom) * plotW
    const y = padY + plotH - (Math.max(0, v) / maxVal) * plotH
    return { index: i, value: Math.max(0, v), x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }
  })
  const linePath = coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ')
  const baseline = Math.round((padY + plotH) * 10) / 10
  const areaPath = coords.length > 1
    ? `${linePath} L${coords[coords.length - 1].x} ${baseline} L${coords[0].x} ${baseline} Z`
    : ''
  const last = coords[coords.length - 1]
  return { linePath, areaPath, lastX: last.x, lastY: last.y, maxVal, points: coords }
}

export interface MapViewportRect {
  vx: number
  vy: number
  vw: number
  vh: number
  viewBox: string
  zoomScale: number
}

/**
 * Computes a clamped SVG viewBox for the 800x380 Natural Earth I map given a base
 * region, an optional zoom multiplier (1..4), and an optional focal coordinate.
 */
export function computeMapViewport(
  base: { vx: number, vy: number, vw: number, vh: number },
  zoomLevel = 1,
  focus?: { cx: number, cy: number } | null,
): MapViewportRect {
  const clampedZoom = Math.max(1, Math.min(4, Number.isFinite(zoomLevel) ? zoomLevel : 1))
  const vw = Math.max(120, Math.min(800, Math.round((base.vw / clampedZoom) * 10) / 10))
  const vh = Math.max(57, Math.min(380, Math.round((base.vh / clampedZoom) * 10) / 10))
  const centerX = focus ? focus.cx : (base.vx + base.vw / 2)
  const centerY = focus ? focus.cy : (base.vy + base.vh / 2)
  const vx = Math.max(0, Math.min(800 - vw, Math.round((centerX - vw / 2) * 10) / 10))
  const vy = Math.max(0, Math.min(380 - vh, Math.round((centerY - vh / 2) * 10) / 10))
  return {
    vx,
    vy,
    vw,
    vh,
    viewBox: `${vx} ${vy} ${vw} ${vh}`,
    zoomScale: Math.round((vw / 800) * 1000) / 1000,
  }
}

export function browserSymbol(browser: string): string {
  const b = String(browser || '').toLowerCase()
  if (b.includes('safari')) return 'safari.fill'
  if (b.includes('chrome') || b.includes('chromium') || b.includes('brave') || b.includes('arc') || b.includes('edge')) return 'globe'
  if (b.includes('firefox')) return 'flame.fill'
  return 'network'
}

export function osSymbol(os: string): string {
  const o = String(os || '').toLowerCase()
  if (o.includes('mac') || o.includes('os x')) return 'laptopcomputer'
  if (o.includes('ios') || o.includes('iphone')) return 'iphone'
  if (o.includes('ipad')) return 'ipad'
  if (o.includes('android')) return 'smartphone'
  if (o.includes('win')) return 'pc'
  if (o.includes('linux') || o.includes('ubuntu')) return 'terminal.fill'
  return 'cpu'
}

export function formatQuotaLabel(label: string): string {
  const raw = String(label || '').trim()
  if (!raw)
    return 'Usage'
  return `${raw.charAt(0).toUpperCase()}${raw.slice(1)}`
}

export function buildPairingDeepLink(p: AnalyticsProfile): string {
  const params = new URLSearchParams()
  params.set('url', p.url)
  params.set('site', p.siteId)
  if (p.readKey)
    params.set('key', p.readKey)
  if (p.name)
    params.set('name', p.name)
  return `analyticshq://connect?${params.toString()}`
}

export function buildShareSummaryText(p: AnalyticsProfile, range: AnalyticsRange, summary: AnalyticsSummary): string {
  const topPage = summary.topPages[0]
  const topCountry = summary.countries[0]
  const lines = [
    `${p.name} (${range}) - AnalyticsHQ`,
    `${formatCountWithUnit(summary.pageviews, 'pageview')} · ${formatCountWithUnit(summary.visitors, 'visitor')} · ${formatCountWithUnit(summary.sessions, 'session')}`,
    `Bounce rate: ${Math.round(summary.bounceRate)}% · Avg duration: ${formatDuration(summary.avgDurationSeconds)} · ${formatCount(summary.realtimeVisitors)} online`,
  ]
  if (topPage)
    lines.push(`Top page: ${topPage.path} (${formatCountWithUnit(topPage.pageviews, 'view')})`)
  if (topCountry)
    lines.push(`Top country: ${friendlyCountryName(topCountry.code, topCountry.name)} (${formatCountWithUnit(topCountry.count, 'pageview')})`)
  lines.push(`${p.url}/dashboard?site=${encodeURIComponent(p.siteId)}`)
  return lines.join('\n')
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

function parseBucketDate(bucket: string): { date: Date, hourly: boolean } | null {
  const raw = String(bucket || '').trim()
  if (!raw)
    return null
  // Hourly UTC buckets: "YYYY-MM-DDTHH" or "YYYY-MM-DD HH"
  const hourMatch = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2})/.exec(raw)
  if (hourMatch) {
    const dt = new Date(Date.UTC(Number(hourMatch[1]), Number(hourMatch[2]) - 1, Number(hourMatch[3]), Number(hourMatch[4])))
    if (!Number.isNaN(dt.getTime()))
      return { date: dt, hourly: true }
  }
  // Daily buckets: "YYYY-MM-DD"
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (dayMatch) {
    const dt = new Date(Number(dayMatch[1]), Number(dayMatch[2]) - 1, Number(dayMatch[3]))
    if (!Number.isNaN(dt.getTime()))
      return { date: dt, hourly: false }
  }
  const fallback = new Date(raw)
  if (!Number.isNaN(fallback.getTime()))
    return { date: fallback, hourly: raw.includes('T') || raw.includes(':') }
  return null
}

function formatHour12(hour24: number): string {
  const h = ((hour24 % 24) + 24) % 24
  const period = h >= 12 ? 'PM' : 'AM'
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${hour12} ${period}`
}

export function formatBucketLabel(bucket: string, range: AnalyticsRange, full = false): string {
  const parsed = parseBucketDate(bucket)
  if (!parsed)
    return bucket
  const { date, hourly } = parsed
  if (hourly || range === '24h') {
    const h = formatHour12(date.getHours())
    if (!full)
      return h
    return `${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}, ${h}`
  }
  if (range === '7d') {
    if (!full)
      return `${SHORT_DAYS[date.getDay()]} ${date.getDate()}`
    return `${SHORT_DAYS[date.getDay()]}, ${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}`
  }
  return `${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}`
}

function niceAxisCeiling(rawMax: number): { max: number, ticks: number[] } {
  const v = Math.max(1, Math.ceil(rawMax))
  if (v <= 2)
    return { max: 2, ticks: [0, 1, 2] }
  if (v <= 4)
    return { max: 4, ticks: [0, 2, 4] }
  if (v <= 6)
    return { max: 6, ticks: [0, 2, 4, 6] }
  if (v <= 9)
    return { max: 9, ticks: [0, 3, 6, 9] }
  const mag = 10 ** Math.floor(Math.log10(v))
  const norm = v / mag
  let niceNorm = 10
  if (norm <= 1.2) niceNorm = 1.2
  else if (norm <= 1.5) niceNorm = 1.5
  else if (norm <= 2) niceNorm = 2
  else if (norm <= 3) niceNorm = 3
  else if (norm <= 4) niceNorm = 4
  else if (norm <= 5) niceNorm = 5
  else if (norm <= 6) niceNorm = 6
  else if (norm <= 8) niceNorm = 8
  const max = Math.round(niceNorm * mag)
  const step = max / 3
  if (Number.isInteger(step))
    return { max, ticks: [0, step, step * 2, max] }
  const step4 = max / 4
  if (Number.isInteger(step4))
    return { max, ticks: [0, step4, step4 * 2, step4 * 3, max] }
  const half = Math.round(max / 2)
  return { max, ticks: [0, half, max] }
}

/**
 * Smooth monotone cubic path (Fritsch-Carlson) so curves never overshoot below 0 or above local peaks.
 */
function buildSmoothLinePath(pts: ReadonlyArray<{ x: number, y: number }>, minY: number, maxY: number): string {
  if (pts.length === 0)
    return ''
  if (pts.length === 1)
    return `M${pts[0].x} ${pts[0].y}`
  if (pts.length === 2)
    return `M${pts[0].x} ${pts[0].y} L${pts[1].x} ${pts[1].y}`

  const n = pts.length
  const dx: number[] = []
  const dy: number[] = []
  const slope: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dxi = Math.max(0.001, pts[i + 1].x - pts[i].x)
    const dyi = pts[i + 1].y - pts[i].y
    dx.push(dxi)
    dy.push(dyi)
    slope.push(dyi / dxi)
  }

  const m: number[] = new Array(n).fill(0)
  m[0] = slope[0]
  m[n - 1] = slope[n - 2]
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      m[i] = 0
    }
    else {
      const w1 = dx[i - 1] + 2 * dx[i]
      const w2 = 2 * dx[i - 1] + dx[i]
      m[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i])
    }
  }

  const clampY = (y: number): number => +Math.max(minY, Math.min(maxY, y)).toFixed(1)
  const parts: string[] = [`M${pts[0].x} ${pts[0].y}`]
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3
    const c1x = +(pts[i].x + seg).toFixed(1)
    const c1y = clampY(pts[i].y + m[i] * seg)
    const c2x = +(pts[i + 1].x - seg).toFixed(1)
    const c2y = clampY(pts[i + 1].y - m[i + 1] * seg)
    parts.push(`C${c1x} ${c1y} ${c2x} ${c2y} ${pts[i + 1].x} ${pts[i + 1].y}`)
  }
  return parts.join(' ')
}

export interface ChartDataPoint {
  index: number
  bucket: string
  label: string
  fullLabel: string
  pageviews: number
  visitors: number
  prevPageviews: number | null
  prevDeltaLabel: string
  sharePct: number
  x: number
  yViews: number
  yVisitors: number
  yPrev: number | null
  barX: number
  barW: number
  viewsBarH: number
  visitorsBarH: number
  prevBarH: number
}

export interface TimeseriesChartModel {
  areaPath: string
  visitorsAreaPath: string
  viewsLine: string
  visitorsLine: string
  previousLine: string
  hasPreviousSeries: boolean
  maxValue: number
  totalPageviews: number
  avgPageviews: number
  avgY: number
  plotLeft: number
  plotRight: number
  plotTop: number
  plotBottom: number
  yTicks: Array<{ value: number, label: string, y: number }>
  xTicks: Array<{ index: number, x: number, label: string, anchor: 'start' | 'middle' | 'end' }>
  points: ChartDataPoint[]
  peakPoint: ChartDataPoint | null
}

export function buildTimeseriesChart(
  series: readonly AnalyticsSeriesPoint[],
  range: AnalyticsRange = '24h',
  width = 880,
  height = 210,
  margins?: { left?: number, right?: number, top?: number, bottom?: number },
  previousSeries?: readonly AnalyticsSeriesPoint[],
): TimeseriesChartModel {
  const plotLeft = margins?.left ?? 40
  const plotRight = width - (margins?.right ?? 14)
  const plotTop = margins?.top ?? 14
  const plotBottom = height - (margins?.bottom ?? 26)
  const plotW = Math.max(10, plotRight - plotLeft)
  const plotH = Math.max(10, plotBottom - plotTop)

  if (series.length === 0) {
    return {
      areaPath: '',
      visitorsAreaPath: '',
      viewsLine: '',
      visitorsLine: '',
      previousLine: '',
      hasPreviousSeries: false,
      maxValue: 0,
      totalPageviews: 0,
      avgPageviews: 0,
      avgY: plotBottom,
      plotLeft,
      plotRight,
      plotTop,
      plotBottom,
      yTicks: [],
      xTicks: [],
      points: [],
      peakPoint: null,
    }
  }

  const prevList = Array.isArray(previousSeries) && previousSeries.length > 0 ? previousSeries : []
  const hasPreviousSeries = prevList.some(p => p.pageviews > 0)
  const prevAligned = series.map((_, i) => {
    if (!hasPreviousSeries)
      return null
    const mappedIdx = prevList.length === series.length
      ? i
      : Math.min(prevList.length - 1, Math.round((i / Math.max(1, series.length - 1)) * (prevList.length - 1)))
    return prevList[mappedIdx]?.pageviews ?? 0
  })

  const rawMax = Math.max(
    1,
    ...series.map(p => Math.max(p.pageviews, p.visitors)),
    ...(hasPreviousSeries ? prevAligned.map(v => v ?? 0) : []),
  )
  const { max: maxVal, ticks: yValues } = niceAxisCeiling(rawMax)
  const totalPageviews = series.reduce((sum, p) => sum + p.pageviews, 0)
  const avgPageviews = series.length > 0 ? Math.round((totalPageviews / series.length) * 10) / 10 : 0
  const stepX = series.length > 1 ? plotW / (series.length - 1) : 0
  const xFor = (i: number): number => series.length === 1 ? +(plotLeft + plotW / 2).toFixed(1) : +(plotLeft + i * stepX).toFixed(1)
  const yFor = (v: number): number => +(plotTop + (1 - Math.max(0, v) / maxVal) * plotH).toFixed(1)

  const slotW = series.length > 1 ? plotW / series.length : Math.min(48, plotW * 0.25)
  const barW = Math.max(3, Math.min(28, Math.round(slotW * 0.64 * 10) / 10))
  const points: ChartDataPoint[] = series.map((p, i) => {
    const prevPv = prevAligned[i]
    const prevDelta = prevPv != null ? formatDelta(p.pageviews, prevPv) : { label: '' }
    const cx = xFor(i)
    const yV = yFor(p.pageviews)
    const yVis = yFor(p.visitors)
    const yP = prevPv != null ? yFor(prevPv) : null
    return {
      index: i,
      bucket: p.bucket,
      label: formatBucketLabel(p.bucket, range, false),
      fullLabel: formatBucketLabel(p.bucket, range, true),
      pageviews: p.pageviews,
      visitors: p.visitors,
      prevPageviews: prevPv,
      prevDeltaLabel: prevDelta.label,
      sharePct: totalPageviews > 0 ? Math.round((p.pageviews / totalPageviews) * 1000) / 10 : 0,
      x: cx,
      yViews: yV,
      yVisitors: yVis,
      yPrev: yP,
      barX: +(Math.max(plotLeft, Math.min(plotRight - barW, cx - barW / 2))).toFixed(1),
      barW,
      viewsBarH: p.pageviews > 0 ? Math.max(2, +(plotBottom - yV).toFixed(1)) : 0,
      visitorsBarH: p.visitors > 0 ? Math.max(2, +(plotBottom - yVis).toFixed(1)) : 0,
      prevBarH: prevPv && prevPv > 0 && yP != null ? Math.max(2, +(plotBottom - yP).toFixed(1)) : 0,
    }
  })

  const viewCoords = points.map(p => ({ x: p.x, y: p.yViews }))
  const visCoords = points.map(p => ({ x: p.x, y: p.yVisitors }))
  const prevCoords = hasPreviousSeries ? points.map(p => ({ x: p.x, y: p.yPrev ?? plotBottom })) : []
  const viewsLine = buildSmoothLinePath(viewCoords, plotTop, plotBottom)
  const visitorsLine = buildSmoothLinePath(visCoords, plotTop, plotBottom)
  const previousLine = hasPreviousSeries ? buildSmoothLinePath(prevCoords, plotTop, plotBottom) : ''
  const areaPath = points.length === 1
    ? `M${plotLeft} ${plotBottom} L${points[0].x} ${points[0].yViews} L${plotRight} ${plotBottom} Z`
    : `${viewsLine} L${points[points.length - 1].x} ${plotBottom} L${points[0].x} ${plotBottom} Z`
  const visitorsAreaPath = points.length === 1
    ? `M${plotLeft} ${plotBottom} L${points[0].x} ${points[0].yVisitors} L${plotRight} ${plotBottom} Z`
    : `${visitorsLine} L${points[points.length - 1].x} ${plotBottom} L${points[0].x} ${plotBottom} Z`

  const yTicks = yValues.map(val => ({
    value: val,
    label: formatCount(val),
    y: yFor(val),
  }))

  const desiredTicks = width >= 600 ? 6 : 4
  const xIndices = new Set<number>()
  if (points.length <= desiredTicks) {
    for (let i = 0; i < points.length; i++)
      xIndices.add(i)
  }
  else {
    for (let k = 0; k < desiredTicks; k++) {
      const idx = Math.round((k / (desiredTicks - 1)) * (points.length - 1))
      xIndices.add(idx)
    }
  }
  const sortedIndices = Array.from(xIndices).sort((a, b) => a - b)
  const xTicks = sortedIndices.map((idx, pos) => ({
    index: idx,
    x: points[idx].x,
    label: points[idx].label,
    anchor: (pos === 0 ? 'start' : (pos === sortedIndices.length - 1 ? 'end' : 'middle')) as 'start' | 'middle' | 'end',
  }))

  let peakPoint: ChartDataPoint | null = null
  for (const pt of points) {
    if (pt.pageviews > 0 && (!peakPoint || pt.pageviews > peakPoint.pageviews))
      peakPoint = pt
  }

  return {
    areaPath,
    visitorsAreaPath,
    viewsLine,
    visitorsLine,
    previousLine,
    hasPreviousSeries,
    maxValue: maxVal,
    totalPageviews,
    avgPageviews,
    avgY: yFor(avgPageviews),
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    yTicks,
    xTicks,
    points,
    peakPoint,
  }
}

export function nearestBucketIndex(points: readonly ChartDataPoint[], viewBoxX: number): number {
  if (points.length === 0)
    return -1
  let bestIdx = 0
  let bestDist = Math.abs(points[0].x - viewBoxX)
  for (let i = 1; i < points.length; i++) {
    const dist = Math.abs(points[i].x - viewBoxX)
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = i
    }
  }
  return bestIdx
}

/**
 * Build reactive SVG area & line paths for native `<Svg>` (AppKit CoreGraphics & UIKit).
 * Uses solid fill-opacity rather than `<linearGradient>` so CoreGraphics IR renders crisply.
 */
export function buildTimeseriesPaths(
  series: readonly AnalyticsSeriesPoint[],
  width = 640,
  height = 176,
): { areaPath: string, viewsLine: string, visitorsLine: string, maxValue: number } {
  const chart = buildTimeseriesChart(series, '24h', width, height, { left: 4, right: 4, top: 10, bottom: 10 })
  return {
    areaPath: chart.areaPath,
    viewsLine: chart.viewsLine,
    visitorsLine: chart.visitorsLine,
    maxValue: chart.maxValue,
  }
}

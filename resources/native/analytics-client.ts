import type { LocalDiscoverySnapshot } from './desktop-sync'
import {
  craftHandle,
  deleteLocalProject,
  deleteSecureSecret,
  exportNativeFile,
  fetchLocalDiscoverySnapshot,
  notifyOtherWindows,
  openNativeSettingsWindow,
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

export interface AnalyticsSummary {
  pageviews: number
  visitors: number
  sessions: number
  bounceRate: number
  avgDurationSeconds: number
  realtimeVisitors: number
  previous: AnalyticsPreviousKpis | null
  timeseries: AnalyticsSeriesPoint[]
  topPages: Array<{ path: string, pageviews: number, visitors: number }>
  referrers: Array<{ source: string, pageviews: number, visitors: number }>
  countries: AnalyticsCountryRow[]
  devices: Array<{ device: string, count: number }>
  browsers: Array<{ browser: string, count: number }>
  operatingSystems: Array<{ os: string, count: number }>
  utmSources: Array<{ source: string, count: number }>
  utmCampaigns: Array<{ campaign: string, count: number }>
  events: Array<{ name: string, count: number, visitors: number }>
  goals: Array<{ name: string, conversions: number, rate: number }>
  vitals: AnalyticsVitalRow[]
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
    topPages: [],
    referrers: [],
    countries: [],
    devices: [],
    browsers: [],
    operatingSystems: [],
    utmSources: [],
    utmCampaigns: [],
    events: [],
    goals: [],
    vitals: [],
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
  const obj = e as { value?: string, text?: string, target?: { value?: string } } | null
  return String(obj?.value ?? obj?.text ?? obj?.target?.value ?? '')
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

  const goals = Array.isArray(s.goals)
    ? s.goals.map((item) => {
        const r = asRecord(item)
        return {
          name: String(r.name ?? ''),
          conversions: Number(r.conversions ?? 0) || 0,
          rate: Number(r.rate ?? 0) || 0,
        }
      }).filter(r => r.name)
    : []

  const vitals: AnalyticsVitalRow[] = Array.isArray(s.vitals)
    ? s.vitals.map((item): AnalyticsVitalRow => {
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
      }).filter(r => r.metric)
    : []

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
    topPages,
    referrers,
    countries,
    devices,
    browsers,
    operatingSystems,
    utmSources,
    utmCampaigns,
    events,
    goals,
    vitals,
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

export async function fetchAnalyticsDashboard(
  profile: AnalyticsProfile,
  range: AnalyticsRange = '7d',
  fetcher: typeof fetch = globalThis.fetch,
): Promise<CachedDashboardSnapshot> {
  const days = range === '24h' ? 1 : range === '30d' ? 30 : range === '90d' ? 90 : 7
  const spanMs = days * 86_400_000
  const to = new Date()
  const from = new Date(to.getTime() - spanMs)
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
  saveCachedSnapshot(profile.id, range, result)
  return result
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
    '',
    'Country,Code,Pageviews,Visitors',
    ...summary.countries.map(c => `${esc(c.name)},${esc(c.code)},${c.count},${c.visitors}`),
  ]
  return exportNativeFile(`analyticshq-${profile.siteId}-${range}.csv`, lines.join('\r\n'), 'text/csv')
}

export function formatCount(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000)
    return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

export function formatDuration(seconds: number): string {
  const sec = Math.max(0, Math.round(seconds || 0))
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return min > 0 ? `${min}m ${rem}s` : `${rem}s`
}

export function formatDelta(current: number, previous: number | null | undefined): { label: string, positive: boolean, neutral: boolean } {
  if (previous == null || previous <= 0)
    return { label: '', positive: true, neutral: true }
  const diff = Math.round(((current - previous) / previous) * 100)
  if (diff === 0)
    return { label: '0%', positive: true, neutral: true }
  return { label: `${diff > 0 ? '+' : ''}${diff}%`, positive: diff > 0, neutral: false }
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

/**
 * Build reactive SVG area & line paths for native `<Svg>` (AppKit CoreGraphics & UIKit).
 * Uses solid fill-opacity rather than `<linearGradient>` so CoreGraphics IR renders crisply.
 */
export function buildTimeseriesPaths(
  series: readonly AnalyticsSeriesPoint[],
  width = 640,
  height = 176,
): { areaPath: string, viewsLine: string, visitorsLine: string, maxValue: number } {
  if (series.length === 0)
    return { areaPath: '', viewsLine: '', visitorsLine: '', maxValue: 0 }
  const padY = 12
  const plotH = height - padY * 2
  const bottom = height - padY
  const maxVal = Math.max(1, ...series.map(p => Math.max(p.pageviews, p.visitors)))
  const stepX = series.length > 1 ? width / (series.length - 1) : width
  const xFor = (i: number): number => series.length === 1 ? width / 2 : +(i * stepX).toFixed(1)
  const yFor = (v: number): number => +(padY + (1 - Math.max(0, v) / maxVal) * plotH).toFixed(1)

  const viewPts = series.map((p, i) => `${xFor(i)} ${yFor(p.pageviews)}`)
  const visPts = series.map((p, i) => `${xFor(i)} ${yFor(p.visitors)}`)
  const viewsLine = viewPts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt}`).join(' ')
  const visitorsLine = visPts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt}`).join(' ')
  const areaPath = `M${xFor(0)} ${bottom} L${viewPts.join(' L')} L${xFor(series.length - 1)} ${bottom} Z`
  return { areaPath, viewsLine, visitorsLine, maxValue: maxVal }
}

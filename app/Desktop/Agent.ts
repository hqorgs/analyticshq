import type { WebviewAgentModule } from '@stacksjs/desktop-build'
import type { DeepLinkIntent } from './profiles'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { createProfileManager, maskKey, normalizeHost, parseDeepLink } from './profiles'
import { fetchFaviconResponse } from '../Support/favicon'

const VENDOR_MIME: Record<string, string> = {
  'ts-maps.js': 'application/javascript; charset=utf-8',
  'ts-maps.css': 'text/css; charset=utf-8',
  'world-countries.geojson': 'application/geo+json; charset=utf-8',
  'ahq-map.js': 'application/javascript; charset=utf-8',
  'desktop-map.js': 'application/javascript; charset=utf-8',
  'desktop.css': 'text/css; charset=utf-8',
}

export interface AnalyticsHqDesktopAgentOptions {
  dataDir: string
  env?: Record<string, string | undefined>
  fetcher?: typeof fetch
  stacksRegistryPath?: string
}

const DEFAULT_URL = 'https://analyticshq.org'

const RANGE_MS: Record<string, number> = {
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '90d': 90 * 86_400_000,
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    },
  })
}

export function createAnalyticsHqDesktopAgent(options: AnalyticsHqDesktopAgentOptions) {
  const fetcher = options.fetcher ?? globalThis.fetch
  const profiles = createProfileManager({
    service: 'analyticshq',
    defaultUrl: DEFAULT_URL,
    dataDir: options.dataDir,
    env: options.env ?? process.env,
    envMapping: { urlKey: 'ANALYTICSHQ_URL', readKeyKey: 'ANALYTICSHQ_READ_KEY', projectKey: 'ANALYTICSHQ_SITE_ID', defaultName: 'AnalyticsHQ' },
    stacksRegistryPath: options.stacksRegistryPath,
  })
  let pendingIntent: DeepLinkIntent | null = null

  function applyDeepLink(url: string | undefined): void {
    const intent = parseDeepLink(url)
    if (!intent)
      return
    if (intent.profileId)
      profiles.selectProfile(intent.profileId)
    pendingIntent = intent
  }

  async function apiGet(host: string, path: string, readKey: string): Promise<{ status: number, ok: boolean, body: unknown }> {
    const res = await fetcher(`${host}${path}`, {
      headers: {
        Authorization: `Bearer ${readKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    })
    const body = await res.json().catch(() => null)
    return { status: res.status, ok: res.ok, body }
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/__desktop/'))
      return undefined

    if (request.method === 'GET' && url.pathname === '/__desktop/favicon') {
      const format = url.searchParams.get('format') === 'raster' ? 'raster' : 'auto'
      return fetchFaviconResponse(url.searchParams.get('domain'), format, fetcher)
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/intent') {
      const intent = pendingIntent
      pendingIntent = null
      return json({ intent })
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/state') {
      const active = profiles.activeProfile()
      const list = profiles.summaries()
      return json({
        connected: Boolean(active),
        url: active?.url ?? DEFAULT_URL,
        siteId: active?.project ?? '',
        siteName: active?.name ?? '',
        keyHint: active ? maskKey(active.readKey) : '',
        activeProfileId: list.activeId,
        profiles: list.profiles,
      })
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/profiles/select') {
      const payload = await request.json().catch(() => null) as { id?: string } | null
      if (!payload?.id)
        return json({ error: 'Profile id is required.' }, 400)
      const selected = profiles.selectProfile(payload.id)
      if (!selected)
        return json({ error: 'Profile not found.' }, 404)
      return json({ ok: true, activeProfileId: selected.id, profiles: profiles.summaries().profiles })
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/config') {
      const payload = await request.json().catch(() => null) as { url?: string, siteId?: string, readKey?: string, name?: string } | null
      let host: string
      try {
        host = normalizeHost(payload?.url, DEFAULT_URL)
      }
      catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Invalid AnalyticsHQ URL.' }, 400)
      }
      const siteId = String(payload?.siteId ?? '').trim()
      const readKey = String(payload?.readKey ?? '').trim()
      if (!siteId)
        return json({ error: 'Site ID is required.' }, 400)
      if (!readKey)
        return json({ error: 'Read key is required.' }, 400)

      const check = await apiGet(host, '/api/v1/usage', readKey).catch((err: unknown) => ({
        status: 0,
        ok: false,
        body: { error: err instanceof Error ? err.message : 'Could not reach AnalyticsHQ.' },
      }))
      if (!check.ok) {
        const errBody = check.body && typeof check.body === 'object' ? check.body as { error?: string } : null
        const message = check.status === 401
          ? 'AnalyticsHQ rejected that read key.'
          : (errBody?.error || `Could not verify AnalyticsHQ key (HTTP ${check.status || 'network'}).`)
        return json({ error: message }, check.status === 401 ? 401 : 502)
      }

      const saved = profiles.saveProfile({
        url: host,
        readKey,
        project: siteId,
        name: payload?.name?.trim() || siteId,
      })
      return json({ ok: true, connected: true, url: saved.url, siteId: saved.project, keyHint: maskKey(saved.readKey), activeProfileId: saved.id, profiles: profiles.summaries().profiles })
    }

    if (request.method === 'DELETE' && (url.pathname === '/__desktop/config' || url.pathname === '/__desktop/profiles')) {
      profiles.removeProfile(url.searchParams.get('id') || undefined)
      const list = profiles.summaries()
      return json({ ok: true, connected: Boolean(profiles.activeProfile()), activeProfileId: list.activeId, profiles: list.profiles })
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/connect/start') {
      const payload = await request.json().catch(() => ({})) as { url?: string, app?: string }
      let host: string
      try {
        host = normalizeHost(payload.url, DEFAULT_URL)
      }
      catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Invalid URL.' }, 400)
      }
      try {
        const res = await fetcher(`${host}/api/cli/connect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ app: payload.app || 'AnalyticsHQ Desktop' }),
          signal: AbortSignal.timeout(15_000),
        })
        const body = await res.json().catch(() => null) as { code?: string, approveUrl?: string, confirmCode?: string, error?: string } | null
        if (!res.ok || !body?.code)
          return json({ error: body?.error || `Connect request failed (HTTP ${res.status}).` }, 502)
        return json({
          host,
          code: String(body.code),
          approveUrl: String(body.approveUrl),
          confirmCode: String(body.confirmCode ?? ''),
        })
      }
      catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not reach AnalyticsHQ.' }, 502)
      }
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/connect/poll') {
      const code = url.searchParams.get('code') ?? ''
      let host: string
      try {
        host = normalizeHost(url.searchParams.get('url'), DEFAULT_URL)
      }
      catch {
        return json({ error: 'Invalid host URL.' }, 400)
      }
      if (!code)
        return json({ error: 'Missing connect code.' }, 400)

      try {
        const res = await fetcher(`${host}/api/cli/connect/${encodeURIComponent(code)}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        })
        const body = await res.json().catch(() => null) as {
          readKey?: string
          status?: string
          error?: string
          project?: { id?: string, name?: string }
        } | null
        if (res.status === 200 && body?.readKey && body?.project?.id) {
          const saved = profiles.saveProfile({
            url: host,
            readKey: String(body.readKey),
            project: String(body.project.id),
            name: body.project?.name ? String(body.project.name) : String(body.project.id),
          })
          return json({ status: 'approved', siteId: saved.project, activeProfileId: saved.id })
        }
        if (res.status === 202 || body?.status === 'pending')
          return json({ status: 'pending' })
        return json({ status: 'expired', error: body?.error || 'Connection request expired.' })
      }
      catch (err) {
        return json({ status: 'error', error: err instanceof Error ? err.message : 'Network error.' }, 502)
      }
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/overview') {
      const conn = profiles.activeProfile()
      const list = profiles.summaries()
      if (!conn || !conn.project)
        return json({ connected: false, activeProfileId: null, profiles: list.profiles })

      const rangeKey = url.searchParams.get('range') || '7d'
      const spanMs = RANGE_MS[rangeKey] ?? RANGE_MS['7d']
      const to = new Date()
      const from = new Date(to.getTime() - spanMs)

      try {
        const qs = `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`
        const [usageRes, summaryRes] = await Promise.all([
          apiGet(conn.url, '/api/v1/usage', conn.readKey),
          apiGet(conn.url, `/api/v1/sites/${encodeURIComponent(conn.project)}/summary?${qs}`, conn.readKey),
        ])

        if (usageRes.status === 401 || summaryRes.status === 401)
          return json({ connected: true, authError: true, activeProfileId: conn.id, profiles: list.profiles, error: 'AnalyticsHQ read key is invalid or revoked.' }, 401)

        const usageObj = usageRes.body && typeof usageRes.body === 'object' ? usageRes.body as { meters?: unknown[] } : null
        const usage = Array.isArray(usageRes.body) ? usageRes.body : (Array.isArray(usageObj?.meters) ? usageObj.meters : [])
        const summaryObj = summaryRes.body && typeof summaryRes.body === 'object' ? summaryRes.body as Record<string, unknown> : null
        const summarySupported = summaryRes.ok && typeof summaryObj?.pageviews === 'number'
        const summary = summarySupported
          ? summaryObj
          : {
          site: { id: conn.project, name: conn.name },
          range: { from: from.toISOString(), to: to.toISOString(), granularity: rangeKey === '24h' ? 'hour' : 'day' },
          pageviews: 0,
          visitors: 0,
          sessions: 0,
          bounceRate: 0,
          avgDurationSeconds: 0,
          realtimeVisitors: 0,
          topPages: [],
          referrers: [],
          devices: [],
          browsers: [],
          countries: [],
          timeseries: [],
          vitals: [],
        }

        const summarySite = summary && typeof summary.site === 'object' && summary.site !== null
          ? summary.site as { name?: string }
          : null

        return json({
          connected: true,
          url: conn.url,
          siteId: conn.project,
          siteName: summarySite?.name || conn.name,
          keyHint: maskKey(conn.readKey),
          activeProfileId: conn.id,
          profiles: list.profiles,
          range: rangeKey,
          fetchedAt: new Date().toISOString(),
          summarySupported,
          usage,
          summary,
        })
      }
      catch (err) {
        return json({
          connected: true,
          activeProfileId: conn.id,
          profiles: list.profiles,
          error: err instanceof Error ? err.message : 'Could not fetch AnalyticsHQ stats.',
        }, 502)
      }
    }

    if (request.method === 'GET' && url.pathname.startsWith('/__desktop/vendor/')) {
      const name = url.pathname.slice('/__desktop/vendor/'.length)
      const mime = VENDOR_MIME[name]
      if (!mime)
        return json({ error: 'not_found' }, 404)
      const filePath = join(process.cwd(), 'public', 'vendor', name)
      if (!existsSync(filePath))
        return json({ error: 'not_found' }, 404)
      return new Response(readFileSync(filePath), {
        status: 200,
        headers: { 'Content-Type': mime, 'Cache-Control': 'public, max-age=3600' },
      })
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/live') {
      const conn = profiles.activeProfile()
      if (!conn || !conn.project)
        return json({ error: 'Not connected' }, 401)
      try {
        const upstream = await fetcher(`${conn.url}/api/v1/sites/${encodeURIComponent(conn.project)}/live`, {
          headers: { Authorization: `Bearer ${conn.readKey}`, Accept: 'text/event-stream' },
          signal: request.signal,
        })
        if (!upstream.ok || !upstream.body)
          return json({ error: `Live stream unavailable (HTTP ${upstream.status})` }, upstream.status || 502)
        return new Response(upstream.body, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, no-transform',
            'Connection': 'keep-alive',
          },
        })
      }
      catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Live stream failed.' }, 502)
      }
    }

    return json({ error: 'not_found' }, 404)
  }

  return { handle, applyDeepLink, profiles }
}

let agent: ReturnType<typeof createAnalyticsHqDesktopAgent> | undefined

export default {
  async start({ dataDir, launch }) {
    agent = createAnalyticsHqDesktopAgent({ dataDir })
    agent.applyDeepLink(launch?.url)
  },

  async secondInstance({ url }) {
    agent?.applyDeepLink(url)
  },

  async fetch(request) {
    return agent ? agent.handle(request) : undefined
  },

  async stop() {
    agent = undefined
  },
} satisfies WebviewAgentModule

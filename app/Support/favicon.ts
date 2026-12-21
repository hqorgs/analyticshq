/**
 * Privacy-first same-origin referrer favicon proxy & deterministic brand badges.
 *
 * The browser never contacts third-party favicon APIs (Google, DuckDuckGo, etc.)
 * so viewing an AnalyticsHQ dashboard never leaks referrer traffic to external
 * servers. Fetches are strictly validated against public DNS hostnames only
 * (blocking IPs, localhost, and private suffixes), bounded in size and time,
 * and cached in memory.
 */

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/
const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.arpa', '.corp', '.intranet']
const NON_DOMAIN_SOURCES = new Set(['direct', '(direct)', 'none', '(none)', 'unknown', 'internal', 'self', 'email', 'newsletter', 'other'])

const BRAND_COLORS: Record<string, string> = {
  'github.com': '#24292f',
  'google.com': '#2563eb',
  'x.com': '#0f172a',
  'twitter.com': '#0ea5e9',
  't.co': '#0f172a',
  'reddit.com': '#ea580c',
  'news.ycombinator.com': '#f97316',
  'linkedin.com': '#0a66c2',
  'youtube.com': '#dc2626',
  'youtu.be': '#dc2626',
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
  'threads.net': '#111827',
  'tiktok.com': '#111827',
  'pinterest.com': '#e60023',
  'dev.to': '#111827',
  'lobste.rs': '#ac130d',
  'apple.com': '#334155',
  'vercel.com': '#111827',
  'cloudflare.com': '#f38020',
  'stripe.com': '#635bff',
  'npm.im': '#cb3837',
}

const FALLBACK_PALETTE = [
  '#2563eb',
  '#4f46e5',
  '#0d9488',
  '#059669',
  '#d97706',
  '#ea580c',
  '#db2777',
  '#7c3aed',
  '#0284c7',
]

const MAX_BYTES = 64 * 1024
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const NEGATIVE_TTL_MS = 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 500

interface CachedIcon {
  bytes: Uint8Array | null
  contentType: string
  expiresAt: number
}

const iconCache = new Map<string, CachedIcon>()

export function extractReferrerDomain(source: string | null | undefined): string | null {
  let raw = String(source ?? '').trim().toLowerCase()
  if (!raw || NON_DOMAIN_SOURCES.has(raw))
    return null
  if (raw.includes('://')) {
    try {
      raw = new URL(raw).hostname.toLowerCase()
    }
    catch {
      return null
    }
  }
  else {
    raw = raw.split(/[/?#]/, 1)[0] || ''
    raw = raw.replace(/:\d+$/, '')
  }
  raw = raw.replace(/^www\./, '').replace(/\.$/, '')
  if (!raw || raw.length > 253 || IPV4_RE.test(raw) || raw.includes(':'))
    return null
  if (raw === 'localhost' || BLOCKED_SUFFIXES.some(suffix => raw.endsWith(suffix)))
    return null
  if (!HOST_RE.test(raw))
    return null
  return raw
}

export function domainBadgeColor(domain: string): string {
  const clean = domain.toLowerCase().replace(/^www\./, '')
  if (BRAND_COLORS[clean])
    return BRAND_COLORS[clean]
  const parts = clean.split('.')
  if (parts.length > 2) {
    const apex = parts.slice(-2).join('.')
    if (BRAND_COLORS[apex])
      return BRAND_COLORS[apex]
  }
  let hash = 0
  for (let i = 0; i < clean.length; i++)
    hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0
  return FALLBACK_PALETTE[Math.abs(hash) % FALLBACK_PALETTE.length]
}

export function domainInitial(domain: string): string {
  const clean = domain.toLowerCase().replace(/^www\./, '')
  const ch = clean.replace(/[^a-z0-9]/g, '').charAt(0).toUpperCase()
  return ch || '?'
}

export function renderMonogramSvg(domain: string): string {
  const bg = domainBadgeColor(domain)
  const letter = domainInitial(domain)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${bg}"/><text x="16" y="21.5" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" font-size="16" font-weight="700" fill="#ffffff">${letter}</text></svg>`
}

function isAllowedRasterMime(ct: string): boolean {
  const mime = ct.split(';')[0]?.trim().toLowerCase() || ''
  return mime === 'image/png'
    || mime === 'image/x-icon'
    || mime === 'image/vnd.microsoft.icon'
    || mime === 'image/jpeg'
    || mime === 'image/webp'
    || mime === 'image/gif'
}

function looksLikeRasterImage(bytes: Uint8Array): string | null {
  if (bytes.length < 4)
    return null
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47)
    return 'image/png'
  // ICO / CUR
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00)
    return 'image/x-icon'
  // JPEG
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF)
    return 'image/jpeg'
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38)
    return 'image/gif'
  // RIFF...WEBP
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  return null
}

function setCached(domain: string, entry: CachedIcon): void {
  if (iconCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = iconCache.keys().next().value
    if (oldestKey)
      iconCache.delete(oldestKey)
  }
  iconCache.set(domain, entry)
}

async function probeCandidate(url: string, fetcher: typeof fetch): Promise<{ bytes: Uint8Array, contentType: string } | null> {
  try {
    const res = await fetcher(url, {
      redirect: 'follow',
      headers: {
        'Accept': 'image/png,image/webp,image/x-icon,image/*;q=0.8',
        'User-Agent': 'AnalyticsHQ-Favicon/1.0',
      },
      signal: AbortSignal.timeout(2500),
    })
    if (!res.ok)
      return null
    // Guard against redirects into private or non-public hostnames.
    if (res.url) {
      const finalHost = extractReferrerDomain(res.url)
      if (!finalHost)
        return null
    }
    const ct = res.headers.get('content-type') || ''
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.length === 0 || buf.length > MAX_BYTES)
      return null
    const sniffed = looksLikeRasterImage(buf)
    if (sniffed)
      return { bytes: buf, contentType: sniffed }
    if (isAllowedRasterMime(ct))
      return { bytes: buf, contentType: ct.split(';')[0]!.trim() }
    return null
  }
  catch {
    return null
  }
}

export async function fetchFaviconResponse(
  rawDomain: string | null | undefined,
  format: 'auto' | 'raster' = 'auto',
  fetcher: typeof fetch = globalThis.fetch,
): Promise<Response> {
  const domain = extractReferrerDomain(rawDomain)
  if (!domain) {
    if (format === 'raster')
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'public, max-age=3600' } })
    return new Response(renderMonogramSvg('web'), {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  const now = Date.now()
  let cached = iconCache.get(domain)
  if (cached && cached.expiresAt <= now) {
    iconCache.delete(domain)
    cached = undefined
  }

  if (!cached) {
    const candidates = [
      `https://${domain}/favicon.ico`,
      `https://${domain}/apple-touch-icon.png`,
      `https://${domain}/favicon-32x32.png`,
    ]
    let found: { bytes: Uint8Array, contentType: string } | null = null
    for (const candidate of candidates) {
      found = await probeCandidate(candidate, fetcher)
      if (found)
        break
    }
    cached = found
      ? { bytes: found.bytes, contentType: found.contentType, expiresAt: now + CACHE_TTL_MS }
      : { bytes: null, contentType: '', expiresAt: now + NEGATIVE_TTL_MS }
    setCached(domain, cached)
  }

  if (cached.bytes) {
    return new Response(new Uint8Array(cached.bytes), {
      status: 200,
      headers: {
        'Content-Type': cached.contentType,
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  if (format === 'raster') {
    return new Response(null, {
      status: 204,
      headers: {
        'Cache-Control': 'public, max-age=3600',
      },
    })
  }

  return new Response(renderMonogramSvg(domain), {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export function clearFaviconCache(): void {
  iconCache.clear()
}

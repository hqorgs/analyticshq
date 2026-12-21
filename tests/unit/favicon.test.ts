import { beforeEach, describe, expect, it } from 'bun:test'
import {
  clearFaviconCache,
  domainBadgeColor,
  domainInitial,
  extractReferrerDomain,
  fetchFaviconResponse,
  renderMonogramSvg,
} from '../../app/Support/favicon'

const MINIMAL_PNG = new Uint8Array([
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
  0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
])

describe('privacy-first favicon proxy', () => {
  beforeEach(() => {
    clearFaviconCache()
  })

  it('extracts valid public domains and blocks direct, IPs, localhost, and private suffixes', () => {
    expect(extractReferrerDomain('https://www.GitHub.com/stacksjs/stacks?ref=1')).toBe('github.com')
    expect(extractReferrerDomain('news.ycombinator.com/item?id=123')).toBe('news.ycombinator.com')
    expect(extractReferrerDomain('Direct')).toBeNull()
    expect(extractReferrerDomain('(direct)')).toBeNull()
    expect(extractReferrerDomain('localhost:3000')).toBeNull()
    expect(extractReferrerDomain('127.0.0.1')).toBeNull()
    expect(extractReferrerDomain('192.168.1.10')).toBeNull()
    expect(extractReferrerDomain('app.internal')).toBeNull()
    expect(extractReferrerDomain('printer.local')).toBeNull()
    expect(extractReferrerDomain('https://[::1]/favicon.ico')).toBeNull()
  })

  it('produces deterministic brand colors, initials, and monogram SVGs', () => {
    expect(domainBadgeColor('github.com')).toBe('#24292f')
    expect(domainBadgeColor('docs.github.com')).toBe('#24292f')
    expect(domainBadgeColor('unknown-site.example')).toBe(domainBadgeColor('unknown-site.example'))
    expect(domainInitial('www.reddit.com')).toBe('R')
    const svg = renderMonogramSvg('github.com')
    expect(svg).toContain('<svg')
    expect(svg).toContain('#24292f')
    expect(svg).toContain('>G<')
  })

  it('returns raster PNG bytes on upstream hit and caches subsequent calls', async () => {
    let calls = 0
    const fetcher = (async (input: string | URL | Request) => {
      calls++
      const url = String(input)
      if (url === 'https://github.com/favicon.ico')
        return new Response(MINIMAL_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } })
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const first = await fetchFaviconResponse('github.com', 'auto', fetcher)
    expect(first.status).toBe(200)
    expect(first.headers.get('Content-Type')).toBe('image/png')
    expect(first.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(MINIMAL_PNG)

    const second = await fetchFaviconResponse('github.com', 'raster', fetcher)
    expect(second.status).toBe(200)
    expect(calls).toBe(1)
  })

  it('falls back to monogram SVG in auto mode and 204 in raster mode on miss or HTML response', async () => {
    const htmlFetcher = (async () =>
      new Response('<html>not an icon</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    ) as unknown as typeof fetch

    const autoRes = await fetchFaviconResponse('example.com', 'auto', htmlFetcher)
    expect(autoRes.status).toBe(200)
    expect(autoRes.headers.get('Content-Type')).toContain('image/svg+xml')
    expect(await autoRes.text()).toContain('>E<')

    const rasterRes = await fetchFaviconResponse('example.com', 'raster', htmlFetcher)
    expect(rasterRes.status).toBe(204)

    const invalidRaster = await fetchFaviconResponse('localhost', 'raster', htmlFetcher)
    expect(invalidRaster.status).toBe(204)
  })

  it('rejects oversized upstream payloads above 64KB', async () => {
    const huge = new Uint8Array(70 * 1024)
    huge.set(MINIMAL_PNG, 0)
    const hugeFetcher = (async () =>
      new Response(huge, { status: 200, headers: { 'Content-Type': 'image/png' } })
    ) as unknown as typeof fetch

    const res = await fetchFaviconResponse('huge-icon.example', 'raster', hugeFetcher)
    expect(res.status).toBe(204)
  })
})

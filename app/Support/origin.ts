import { config } from '@stacksjs/config'
import { normalizeOrigin } from '../Analytics/install'

/**
 * Is this request's `Origin` one of ours?
 *
 * A guard for a cookie-authenticated POST whose effect is worth forging: a
 * browser attaches `Origin` to every cross-site POST, so refusing the ones
 * that are not ours stops a third-party page driving the endpoint with the
 * visitor's session. A request with no `Origin` at all is let through,
 * because that is what a server to server call and curl look like, and the
 * endpoint behind this still requires a session.
 *
 * Compared against configuration and not the Host header: behind the proxy
 * the app sees the upstream's host, never the public one, so the two could
 * never match. `config.app.url` is the statement of who this application is,
 * and every absolute link is already built from it.
 *
 * `www.` is accepted alongside the bare host, since an `Origin` can carry
 * either form.
 */
export function sameOrigin(request: { headers?: { get?: (name: string) => string | null } }, configured: string = String(config.app?.url || '')): boolean {
  const fetchSite = request.headers?.get?.('sec-fetch-site')?.trim().toLowerCase()
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')
    return false

  const origin = request.headers?.get?.('origin')?.trim()
  const referer = request.headers?.get?.('referer')?.trim()
  const authHeader = request.headers?.get?.('authorization')?.trim()
  const hasCookie = Boolean(request.headers?.get?.('cookie')?.trim())

  if (!origin) {
    if (referer) {
      return matchesConfiguredOrigin(referer, configured)
    }
    // Reject cookie-bearing browser mutations that omit both Origin and Referer
    // (unless authenticated via Authorization: Bearer or explicit Fetch Metadata).
    if (hasCookie && !authHeader && fetchSite !== 'same-origin')
      return false
    return true
  }

  return matchesConfiguredOrigin(origin, configured)
}

function matchesConfiguredOrigin(candidate: string, configured: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(candidate)
  }
  catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return false

  let target: URL
  try {
    target = new URL(normalizeOrigin(configured))
  }
  catch {
    return false
  }

  if (parsed.protocol !== target.protocol)
    return false

  const bare = target.host.startsWith('www.') ? target.host.slice(4) : target.host
  return parsed.host === bare || parsed.host === `www.${bare}`
}

/**
 * Who is signed in, for server-rendered pages.
 *
 * Returns the shape stx's `@auth` / `@guest` directives read from the render
 * context (`auth.check`, `auth.user`), so a page or layout does
 *
 *   const auth = await sessionFrom(typeof cookies !== 'undefined' ? cookies : {})
 *
 * and its template can use the directives directly. The session is the
 * HttpOnly cookie the framework's sign-in sets. Both halves are the framework's:
 * `authCookieName()` is the name its actions write the cookie under
 * (config.auth.cookie.name, `auth-token`), and `Auth.getUserFromToken` is what
 * its own middleware resolves the token with, so a revoked or expired session
 * is signed out here on the next render. No cookie means no lookup, so a
 * signed-out visitor costs nothing.
 *
 * Only the name and email are exposed: the template needs no more, and a
 * field that is not here cannot end up in a page.
 */
import { authCookieName } from '@stacksjs/auth/cookie'

export interface PageSession {
  check: boolean
  user: { name: string, email: string } | null
}

const SIGNED_OUT: PageSession = { check: false, user: null }

export async function sessionFrom(cookies: Record<string, string | undefined> | null | undefined): Promise<PageSession> {
  const token = cookies?.[authCookieName()] || ''
  if (!token)
    return SIGNED_OUT
  try {
    const { Auth } = await import('@stacksjs/auth')
    const viewer = await Auth.getUserFromToken(token)
    if (!viewer)
      return SIGNED_OUT
    return { check: true, user: { name: String(viewer.name || ''), email: String(viewer.email || '') } }
  }
  catch {
    return SIGNED_OUT
  }
}

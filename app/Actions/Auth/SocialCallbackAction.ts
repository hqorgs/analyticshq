import type { RequestInstance } from '@stacksjs/types'
import { randomBytes } from 'node:crypto'
import { Action } from '@stacksjs/actions'
import { Auth, authCookieForBrowserSession, getTwoFactorState, register } from '@stacksjs/auth'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import { buildOAuthStateCookie, isSocialProvider, OAUTH_STATE_COOKIE, readCookieValue, socialConfigured, socialDriver, verifyState } from '../../Support/social'

/** The id of the account with this email, or null. */
async function userIdByEmail(email: string): Promise<number | null> {
  const rows = await db.unsafe('SELECT id FROM users WHERE lower(email) = $1 LIMIT 1', [email])
  const id = Number(rows[0]?.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

function fail(code: string): Response {
  const headers = new Headers({
    Location: `/login?error=${encodeURIComponent(code)}`,
  })
  headers.append('Set-Cookie', buildOAuthStateCookie('', true))
  return new Response(null, { status: 303, headers })
}

export default new Action({
  name: 'SocialCallbackAction',
  description: 'Handle the OAuth callback from a social provider',
  method: 'GET',
  async handle(request: RequestInstance) {
    const provider = request.getParam('provider')
    const code = String(request.query.code ?? '')
    const state = String(request.query.state ?? '')
    const cookieState = readCookieValue(request.headers.get('cookie'), OAUTH_STATE_COOKIE)

    if (!isSocialProvider(provider) || !socialConfigured(provider))
      return fail('oauth_provider')
    const driver = socialDriver(provider)
    if (!verifyState(state, Date.now(), cookieState))
      return fail('oauth_state')
    if (!code)
      return fail('oauth_cancelled')

    let social
    try {
      const token = await driver.getAccessToken(code)
      social = await driver.getUserByToken(token)
    }
    catch (error) {
      log.warn(`[auth:social] ${provider} callback exchange failed`, error)
      return fail('oauth_exchange')
    }

    const email = (social.email || '').toLowerCase().trim()
    if (!email)
      return fail('oauth_no_email')

    const existing = await userIdByEmail(email)

    // Fail closed: only explicit `emailVerified === true` may link onto an
    // existing account (null/undefined/false refuse to prevent account takeover).
    if (existing && social.emailVerified !== true)
      return fail('oauth_unverified')

    // Never bypass two-factor authentication on an existing account.
    if (existing) {
      const twoFactor = await getTwoFactorState(existing).catch(() => null)
      if (twoFactor?.enabled)
        return fail('oauth_2fa_required')
    }

    let userId = existing
    if (!userId) {
      const randomPassword = randomBytes(32).toString('hex')
      await register({ name: social.name || email.split('@')[0], email, password: randomPassword })
      userId = await userIdByEmail(email)
      if (!userId)
        return fail('oauth_create_failed')
    }

    const avatar = social.avatar && social.avatar.length <= 255 ? social.avatar : null
    await db.unsafe(
      'UPDATE users SET provider = $1, provider_id = $2, avatar = COALESCE($3, avatar) WHERE id = $4',
      [provider, String(social.id), avatar, userId],
    )

    const result = await Auth.loginUsingId(userId)
    if (!result?.token)
      return fail('oauth_signin_failed')

    // Uniform HQ auth: mirror the issued bearer into the HttpOnly `auth-token`
    // cookie the SSR dashboard authenticates from, written by the framework from
    // config/auth.ts exactly as a password sign-in writes it, then land on
    // /dashboard as a normal navigation so the server reads the fresh cookie.
    // No localStorage, no bearer in the response, no `?token=` in the URL. The
    // baseline session tier applies - the OAuth path has no "remember me" box.
    return new Response(null, {
      status: 302,
      headers: {
        'Location': '/dashboard',
        'Set-Cookie': authCookieForBrowserSession(result.token, result.expiresIn),
      },
    })
  },
})

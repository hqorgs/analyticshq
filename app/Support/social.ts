/**
 * Social sign-in: the provider drivers and the signed OAuth `state`.
 *
 * Shared by SocialRedirectAction and SocialCallbackAction, which each kept
 * their own copy of both and read the config through `as any`. The config is
 * this app's own `config/services.ts` and `config/app.ts`, imported directly so
 * the provider keys are typed as written there.
 *
 * `state` is `<ms>.<hmac>`, keyed by APP_KEY and good for ten minutes, so the
 * callback can reject a forged or replayed request without server-side session
 * storage. With no APP_KEY there is nothing to sign with: it used to fall back
 * to a constant anyone could read in the source, and now social sign-in is
 * simply unavailable instead.
 */
import process from 'node:process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { GitHubProvider, GoogleProvider } from '@stacksjs/socials'
import app from '../../config/app'
import auth from '../../config/auth'
import services from '../../config/services'

export type SocialProvider = 'github' | 'google'

const STATE_TTL_MS = 600_000
export const OAUTH_STATE_COOKIE = 'ahq_oauth_state'

export function isSocialProvider(v: string): v is SocialProvider {
  return v === 'github' || v === 'google'
}

/** Whether the provider has credentials, and state can be signed. */
export function socialConfigured(provider: SocialProvider): boolean {
  return Boolean(services[provider].clientId && stateKey())
}

export function socialDriver(provider: SocialProvider): GitHubProvider | GoogleProvider {
  const { clientId, clientSecret, redirectUrl } = services[provider]
  const creds = { clientId, clientSecret, redirectUrl }
  return provider === 'github' ? new GitHubProvider(creds) : new GoogleProvider(creds)
}

function stateKey(): string {
  return String(app.key || process.env.APP_KEY || '')
}

function sign(payload: string, key: string): string {
  return createHmac('sha256', key).update(payload).digest('hex').slice(0, 32)
}

/** A fresh signed state carrying a random nonce, or null when APP_KEY is unset. */
export function signState(now: number = Date.now(), nonce: string = randomBytes(16).toString('hex')): string | null {
  const key = stateKey()
  if (!key)
    return null
  const ts = String(now)
  const payload = `${ts}.${nonce}`
  return `${payload}.${sign(payload, key)}`
}

export function verifyState(state: string, now: number = Date.now(), expectedCookieState?: string | null): boolean {
  const key = stateKey()
  const parts = state.split('.')
  if (!key || (parts.length !== 2 && parts.length !== 3))
    return false
  const ts = parts[0]
  const sig = parts[parts.length - 1]
  const payload = parts.length === 3 ? `${parts[0]}.${parts[1]}` : parts[0]
  if (!ts || !sig || !payload)
    return false

  const expected = Buffer.from(sign(payload, key))
  const given = Buffer.from(sig)
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return false

  // When a browser-bound cookie was supplied (normal OAuth callback), require
  // exact constant-time equality to prevent Login CSRF and state replay.
  if (expectedCookieState !== undefined) {
    if (!expectedCookieState)
      return false
    const a = Buffer.from(state)
    const b = Buffer.from(expectedCookieState)
    if (a.length !== b.length || !timingSafeEqual(a, b))
      return false
  }

  const age = now - Number(ts)
  return Number.isFinite(age) && age >= 0 && age < STATE_TTL_MS
}

export function buildOAuthStateCookie(state: string, clear = false): string {
  const secure = auth.cookie?.secure ? '; Secure' : ''
  if (clear)
    return `${OAUTH_STATE_COOKIE}=; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`
  return `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=600${secure}`
}

export function readCookieValue(cookieHeader: string | null | undefined, name: string): string {
  if (!cookieHeader)
    return ''
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1)
      continue
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim())
      }
      catch {
        return ''
      }
    }
  }
  return ''
}

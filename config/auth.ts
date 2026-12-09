import type { AuthConfig } from '@stacksjs/types'
import process from 'node:process'
import { env } from '@stacksjs/env'

/**
 * **Authentication Configuration**
 *
 * This configuration defines all of your authentication options. Because Stacks is fully-typed,
 * you may hover any of the options below and the definitions will be provided. In case
 * you have any questions, feel free to reach out via Discord or GitHub Discussions.
 */
export default {
  enabled: true,

  /**
   * The authentication guard to use for your application.
   */
  default: 'api',

  /**
   * The authentication guards available for your application.
   */
  guards: {
    api: {
      driver: 'token',
      provider: 'users',
    },
  },

  /**
   * The authentication providers available for your application.
   */
  providers: {
    users: {
      driver: 'database',
      table: 'users',
    },
  },

  /**
   * The username field used for authentication.
   */
  username: env.AUTH_USERNAME_FIELD || 'email',

  /**
   * The password field used for authentication.
   */
  password: env.AUTH_PASSWORD_FIELD || 'password',

  /**
   * Access-token expiry in milliseconds (default: 7 days).
   *
   * The lifetime of a token issued WITHOUT a browser-session policy: a personal
   * access token, and the entry points that have no "keep me signed in" box and
   * do not ask the policy (social sign-in today). Browser sign-in reads the
   * `browserSession` block below instead, whose baseline is the same week.
   *
   * It was 1h before (a sane API-bearer TTL but a hostile session, patched over
   * with a client-side refresh rotation). The uniform HQ model drops refresh
   * and makes the long-lived cookie the session. AUTH_TOKEN_EXPIRY overrides it
   * per environment without a deploy.
   */
  tokenExpiry: env.AUTH_TOKEN_EXPIRY || 7 * 24 * 60 * 60 * 1000,

  /**
   * Browser session policy, in milliseconds.
   *
   * The framework's own LoginAction, RegisterAction and
   * VerifyTwoFactorLoginAction issue the session from these two lifetimes:
   * `resolveBrowserSessionPolicy(remember)` picks `rememberedLifetime` when the
   * sign-in form's "Keep me signed in for 30 days" box is checked and
   * `baselineLifetime` otherwise, then stamps BOTH the
   * `oauth_access_tokens.expires_at` row and the cookie's Max-Age from that one
   * number. Nothing extends either afterwards (`getUserFromToken` bumps
   * `updated_at` and leaves `expires_at` alone), so this is the real session
   * cap: a signed-in operator is logged out exactly this long after sign-in,
   * whatever they did in between.
   *
   * `rememberedLifetime` is written out because it DEFAULTS TO
   * `baselineLifetime` when omitted: leaving it out would quietly turn "keep me
   * signed in for 30 days" into 7, with no error and nothing else failing.
   * tests/unit/browser-session.test.ts fails if that ever regresses.
   */
  browserSession: {
    baselineLifetime: 7 * 24 * 60 * 60 * 1000,
    rememberedLifetime: 30 * 24 * 60 * 60 * 1000,

    // No refresh token. This app mounts no /auth/refresh route and no cookie
    // stores one: the `auth-token` cookie IS the session. The app's own sign-in
    // actions never put one in a response either, so `false` keeps the login,
    // register and two-factor bodies the shape they have always had, and stops
    // writing an `oauth_refresh_tokens` row nothing reads.
    withRefreshToken: false,

    // A plain HTML navigation that posts to /logout lands on the sign-in page
    // instead of rendering the JSON answer. The dashboard and account pages
    // sign out with a fetch and are answered in JSON either way.
    logoutRedirect: '/login',
  },

  /**
   * The session cookie's attributes.
   *
   * These are what the app's own cookie helper wrote before the framework took
   * sign-in over, so a browser sees the same cookie: `auth-token`, whole site,
   * HttpOnly (always, not configurable), SameSite=Lax.
   *
   * `secure` is decided here and not left to the framework's inference.
   * `shouldSecureAuthCookie()` reads `config.app.url`, and config/app.ts falls
   * back to `stacks.localhost`, a loopback host, so an APP_URL that was
   * absent or failed to decrypt would drop Secure from a 7 to 30 day session
   * cookie with nothing to notice it. The predicate is the one the app has
   * always used: Secure everywhere except a local or test environment.
   */
  cookie: {
    name: 'auth-token',
    path: '/',
    sameSite: 'Lax',
    secure: !['', 'local', 'development', 'dev', 'test', 'testing']
      .includes(String(process.env.APP_ENV ?? process.env.NODE_ENV ?? '').toLowerCase()),
  },

  /**
   * Refresh-token expiry in milliseconds (default: 30 days).
   *
   * NOT WIRED UP. The uniform HQ auth model has no refresh exchange - the
   * long-lived `auth-token` cookie IS the session - and
   * `browserSession.withRefreshToken` above is off, so a browser sign-in mints
   * none. This only bounds the refresh row a token issued outside that policy
   * still gets.
   */
  refreshTokenExpiry: env.AUTH_REFRESH_TOKEN_EXPIRY || 30 * 24 * 60 * 60 * 1000,

  /**
   * The token rotation time in hours (default: 24 hours).
   */
  tokenRotation: env.AUTH_TOKEN_ROTATION || 24,

  /**
   * The token abilities that are granted by default.
   */
  defaultAbilities: ['*'],

  /**
   * The token name used when creating new tokens.
   */
  defaultTokenName: 'auth-token',

  // The cookie is named by `cookie.name` above. This label is what a personal
  // access token is called in `oauth_access_tokens.name`; the framework only
  // falls back to it for the cookie when `cookie.name` is unset, and the two
  // are the same string here so an older reader agrees with the writer.

  /**
   * Password reset configuration.
   */
  passwordReset: {
    /**
     * Token expiration time in minutes.
     * After this time, the reset link becomes invalid.
     *
     * @default 60
     */
    expire: env.AUTH_PASSWORD_RESET_EXPIRE ||60,

    /**
     * Throttle time in seconds between password reset requests.
     * Users must wait this long before requesting another reset email.
     *
     * @default 60
     */
    throttle: env.AUTH_PASSWORD_RESET_THROTTLE ||60,

    /**
     * Where the emailed reset link points. Pointed at OUR page on purpose.
     *
     * The framework default is `/password/reset/{token}?email={email}`
     * (@stacksjs/auth password/reset.js:72), which collides confusingly with the
     * POST API endpoint of the same name that routes/auth.ts registers: one is a
     * page a human opens, the other is JSON the page submits to, and they would
     * differ only by HTTP method and a trailing segment.
     *
     * {token} and {email} are substituted by the mailer; {email} is already
     * URL-encoded at substitution time, so it must not be encoded again here.
     */
    url: '/reset-password?token={token}&email={email}',
  },
} satisfies AuthConfig

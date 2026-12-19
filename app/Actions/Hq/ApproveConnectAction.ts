import { inviteBundle } from '../../Hq/bundle'
import type { RouterRequest } from './shared'
import { Action } from '@stacksjs/actions/runtime'
import { log } from '@stacksjs/logging'
import { rateLimit } from '../../Hq/limits'
import { hq } from '../../Hq/service'
import { sameOrigin } from '../../Support/origin'
import { json, userIdOf } from './shared'

const APPROVE_LIMIT = 10
const APPROVE_WINDOW_MS = 60_000

export default new Action({
  name: 'ApproveConnectAction',
  description: 'Approve a pending HQ connect request after verifying origin, session, rate limit, and confirmation code',
  method: 'POST',
  apiResponse: false,

  async handle(request) {
    const req = request as unknown as RouterRequest
    if (!sameOrigin(req))
      return json({ error: 'forbidden' }, 403)
    const id = userIdOf(req)
    if (id === null)
      return json({ error: 'unauthorized' }, 401)

    const limit = rateLimit(`hq-approve:${id}`, APPROVE_LIMIT, APPROVE_WINDOW_MS)
    if (!limit.ok)
      return json({ error: 'Too many attempts. Wait a minute and try again.' }, 429, { 'Retry-After': String(limit.retryAfter) })

    const code = String(req.params?.code ?? '')

    try {
      // Delegate confirmation verification directly to hq.approveConnect() so
      // every wrong guess records a failed attempt and enforces the 5-attempt lockout.
      const result = await hq.approveConnect(code, { id }, req.jsonBody?.confirm)
      if (!result.ok) {
        if (result.reason === 'confirmation_mismatch') {
          return json({
            error: 'That code does not match. Enter the confirmation code your terminal is showing.',
            reason: result.reason,
          }, 422)
        }
        if (result.reason === 'too_many_attempts') {
          return json({
            error: 'Too many failed confirmation attempts. Run the command again.',
            reason: result.reason,
          }, 429)
        }
        return json({
          error: result.reason === 'already_approved'
            ? 'This connection was already approved.'
            : 'This connection request has expired. Run the command again.',
          reason: result.reason,
        }, result.reason === 'already_approved' ? 409 : 410)
      }
      return json({ ok: true, project: result.project, bundleSent: await inviteBundle(req.jsonBody?.bundle, Number(id), String(result.project.id)) })
    }
    catch (error) {
      log.error(`[hq] could not approve connect: ${error instanceof Error ? error.message : String(error)}`)
      return json({ error: 'Could not approve the connection. Please try again.' }, 500)
    }
  },
})

import { Action } from '@stacksjs/actions'
import { log } from '@stacksjs/logging'
import { manageSubscription } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { billingEnabled } from '../../../config/plans'
import { allowedActions, statusLine, summarizeSubscription } from '../../Analytics/billing'
import { currentSubscription, userIdOf } from '../../Analytics/subscriptions'

/**
 * Undo a cancel before the period ends (hqorgs/analyticshq#46). Pro carries on
 * and renews as before, with no new checkout. Once the period has ended the
 * subscription is gone and the way back is the pricing page.
 */
export default new Action({
  name: 'ResumePlanAction',
  description: 'Keep a Pro subscription that was set to cancel at period end',
  method: 'POST',
  async handle(request) {
    const userId = userIdOf(await request.user())
    if (!userId)
      return response.unauthorized('Authentication required')
    if (!billingEnabled())
      return response.json({ error: 'Billing is not enabled on this install.' }, 404)

    const row = await currentSubscription(userId)
    if (!row?.provider_id || (row.provider_status !== 'active' && row.provider_status !== 'trialing'))
      return response.json({ error: 'There is no canceled plan to resume. Choose a plan on the pricing page.' }, 409)

    try {
      const summary = summarizeSubscription(await manageSubscription.resume(row.provider_id))
      log.info('[billing] subscription resumed', { userId, subscription: row.provider_id })
      return response.json({ summary, line: statusLine(summary), actions: allowedActions(summary.status) })
    }
    catch (error) {
      log.error('[billing] resume failed', { userId, error })
      return response.json({ error: 'Could not resume right now. Please try again in a minute.' }, 503)
    }
  },
})

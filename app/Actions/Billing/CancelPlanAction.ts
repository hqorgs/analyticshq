import { Action } from '@stacksjs/actions'
import { log } from '@stacksjs/logging'
import { manageSubscription } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { billingEnabled } from '../../../config/plans'
import { allowedActions, MANAGEABLE_STATUSES, statusLine, summarizeSubscription } from '../../Analytics/billing'
import { currentSubscription, userIdOf } from '../../Analytics/subscriptions'

/**
 * Cancel Pro at the end of the paid period (hqorgs/analyticshq#46).
 *
 * Never immediately: the customer keeps what they paid for, and `userIsPro()`
 * keeps answering yes until Stripe ends the subscription. The local row is left
 * to the `customer.subscription.updated` webhook that follows.
 */
export default new Action({
  name: 'CancelPlanAction',
  description: 'Cancel the Pro subscription at the end of the current period',
  method: 'POST',
  async handle(request) {
    const userId = userIdOf(await request.user())
    if (!userId)
      return response.unauthorized('Authentication required')
    if (!billingEnabled())
      return response.json({ error: 'Billing is not enabled on this install.' }, 404)

    const row = await currentSubscription(userId)
    if (!row?.provider_id || !(MANAGEABLE_STATUSES as readonly string[]).includes(String(row.provider_status)))
      return response.json({ error: 'There is no active subscription to cancel.' }, 409)

    try {
      const summary = summarizeSubscription(await manageSubscription.cancelAtPeriodEnd(row.provider_id))
      log.info('[billing] subscription set to cancel at period end', { userId, subscription: row.provider_id })
      return response.json({ summary, line: statusLine(summary), actions: allowedActions(summary.status) })
    }
    catch (error) {
      log.error('[billing] cancel failed', { userId, error })
      return response.json({ error: 'Could not cancel right now. Please try again in a minute.' }, 503)
    }
  },
})

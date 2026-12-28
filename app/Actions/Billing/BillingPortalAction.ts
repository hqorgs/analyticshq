import { Action } from '@stacksjs/actions'
import { config } from '@stacksjs/config'
import { log } from '@stacksjs/logging'
import { manageBillingPortal } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { billingEnabled } from '../../../config/plans'
import { normalizeOrigin } from '../../Analytics/install'
import { stripeCustomerId, userIdOf } from '../../Analytics/subscriptions'

/**
 * A one-time link into the Stripe customer portal (hqorgs/analyticshq#46): the
 * card on file, billing details, every invoice, and cancel. The portal's
 * options come from `portal` in config/saas.ts, which `buddy stripe:setup`
 * writes to the Stripe account. The link expires in minutes, so one is made
 * per click and never stored.
 */
export default new Action({
  name: 'BillingPortalAction',
  description: 'Open the Stripe customer portal for the signed-in account',
  method: 'POST',
  async handle(request) {
    const userId = userIdOf(await request.user())
    if (!userId)
      return response.unauthorized('Authentication required')
    if (!billingEnabled())
      return response.json({ error: 'Billing is not enabled on this install.' }, 404)

    const customer = await stripeCustomerId(userId)
    if (!customer)
      return response.json({ error: 'There is no billing account yet. It starts with your first upgrade.' }, 409)

    const origin = normalizeOrigin(String(config.app?.url || 'https://analyticshq.org'))
    try {
      const session = await manageBillingPortal.createSession(customer, { returnUrl: `${origin}/account#billing` })
      return response.json({ url: session.url })
    }
    catch (error) {
      log.error('[billing] portal session failed', { userId, error })
      return response.json({ error: 'Billing management is not available right now. Please try again soon.' }, 503)
    }
  },
})

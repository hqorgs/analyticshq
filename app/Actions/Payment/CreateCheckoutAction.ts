import type { RequestInstance } from '@stacksjs/types'
import { Action } from '@stacksjs/actions'
import { config } from '@stacksjs/config'
import { log } from '@stacksjs/logging'
import { getPrice } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { userIsPro } from '../../Analytics/entitlements'
import { normalizeOrigin } from '../../Analytics/install'

/**
 * Start a Stripe Checkout session for the Pro plan (subscription mode) and
 * return its hosted URL. The client redirects the browser there. The price is
 * resolved from its Stripe `lookup_key` (see config/saas.ts), so no price id is
 * hard-coded. Requires an authenticated user.
 */
export default new Action({
  name: 'CreateCheckoutAction',
  description: 'Create a Stripe Checkout session for the Pro plan',
  method: 'POST',
  async handle(request: RequestInstance) {
    const user = await request.user()
    if (!user)
      return response.unauthorized('Authentication required')

    const userId = Number((user as { id?: unknown }).id)
    if (Number.isInteger(userId) && userId > 0 && await userIsPro(userId))
      return response.json({ error: 'You already have an active Pro subscription.' }, 409)

    const interval = request.get<unknown>('interval') === 'yearly' ? 'yearly' : 'monthly'
    const lookupKey = interval === 'yearly' ? 'analyticshq_pro_yearly' : 'analyticshq_pro_monthly'
    const origin = normalizeOrigin(String(config.app?.url || 'https://analyticshq.org'))

    try {
      const price = await getPrice(lookupKey)
      if (!price)
        return response.json({ error: 'Billing is not configured yet.' }, 503)

      const checkout = await user.checkout([{ priceId: price.id, quantity: 1 }], {
        mode: 'subscription',
        allowPromotions: true,
        success_url: `${origin}/dashboard?upgraded=1`,
        cancel_url: `${origin}/pricing`,
      })

      return response.json({ url: checkout.url })
    }
    catch (error) {
      log.error('[billing] Stripe checkout session creation failed', error)
      return response.json({ error: 'Billing is not available yet. Please try again soon.' }, 503)
    }
  },
})

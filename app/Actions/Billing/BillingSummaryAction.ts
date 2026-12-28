import type { BillingSummary } from '../../Analytics/billing'
import { Action } from '@stacksjs/actions'
import { log } from '@stacksjs/logging'
import { listInvoices, stripe } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { billingEnabled } from '../../../config/plans'
import { allowedActions, statusLine, summarizeRow, summarizeSubscription } from '../../Analytics/billing'
import { currentSubscription, stripeCustomerId, userIdOf } from '../../Analytics/subscriptions'

/**
 * What the account page's Billing card shows (hqorgs/analyticshq#46): the plan,
 * when it renews or ends, which of cancel, resume and the portal apply, and the
 * last twelve invoices.
 *
 * Stripe is asked for the subscription so the renewal date is exact. When it
 * cannot be reached the local row still answers, without a date, so the card
 * degrades instead of failing.
 */
export default new Action({
  name: 'BillingSummaryAction',
  description: 'The current plan, its renewal or end date, and recent invoices',
  method: 'GET',
  async handle(request) {
    const userId = userIdOf(await request.user())
    if (!userId)
      return response.unauthorized('Authentication required')
    if (!billingEnabled())
      return response.json({ enabled: false })

    const row = await currentSubscription(userId)
    let summary: BillingSummary = summarizeRow(row)
    if (row?.provider_id) {
      try {
        summary = summarizeSubscription(await stripe.subscriptions.retrieve(row.provider_id))
      }
      catch (error) {
        log.warn('[billing] could not read the subscription from Stripe, answering from the local row', { error })
      }
    }

    const customer = await stripeCustomerId(userId)
    const invoices = customer
      ? await listInvoices(customer, { limit: 12 }).then(r => r.data).catch((error) => {
          log.warn('[billing] could not list invoices', { error })
          return []
        })
      : []

    return response.json({
      enabled: true,
      summary,
      line: statusLine(summary),
      actions: allowedActions(summary.status),
      invoices: invoices.map(i => ({
        id: i.id,
        number: i.number,
        status: i.status,
        created: i.created,
        total: i.total,
        currency: i.currency,
        url: i.hostedInvoiceUrl,
        pdf: i.invoicePdf,
      })),
    })
  },
})

import type { RequestInstance } from '@stacksjs/types'
import { Action } from '@stacksjs/actions'
import { services } from '@stacksjs/config'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import type { Stripe } from '@stacksjs/payments'
import { constructEvent, handleWebhookEvent, Payment } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { endsAtFor } from '../Analytics/billing'

type SubscriptionEvent = Parameters<NonNullable<Parameters<typeof Payment.onSubscription>[0]['created']>>[0]

async function syncSubscription(event: SubscriptionEvent): Promise<void> {
  const sub = event.data.object as Stripe.Subscription
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id
  if (!customerId) {
    log.warn('[billing:webhook] subscription event missing customer id', { eventId: event.id, type: event.type })
    return
  }

  const user = await db.selectFrom('users').where('stripe_id', '=', customerId).selectAll().executeTakeFirst()
  if (!user) {
    log.warn('[billing:webhook] subscription event for unknown stripe customer', { customerId, subscriptionId: sub.id })
    return
  }

  const item = sub.items?.data?.[0]
  const providerPriceId = item?.price?.id ?? ''
  const unitPrice = Number(item?.price?.unit_amount ?? 0)
  const quantity = item?.quantity ?? 1

  // When a canceled-at-period-end plan stops, or NULL while it renews. A cancel
  // or a resume, here or in the Stripe portal, arrives as an update, so this is
  // the one place `ends_at` is written (#46).
  const endsAt = endsAtFor(sub)

  // Atomic upsert avoids duplicate-key races when Stripe delivers created + updated concurrently.
  await db.unsafe(
    `INSERT INTO subscriptions (user_id, type, plan, provider_id, provider_status, provider_type, provider_price_id, unit_price, quantity, ends_at)
     VALUES ($1, 'default', 'pro', $2, $3, 'stripe', $4, $5, $6, $7)
     ON CONFLICT (provider_id) DO UPDATE SET
       provider_status = EXCLUDED.provider_status,
       provider_price_id = EXCLUDED.provider_price_id,
       unit_price = EXCLUDED.unit_price,
       quantity = EXCLUDED.quantity,
       ends_at = EXCLUDED.ends_at`,
    [(user as { id: number }).id, sub.id, sub.status, providerPriceId, unitPrice, quantity, endsAt],
  )
}

Payment.onSubscription({
  created: syncSubscription,
  updated: syncSubscription,
  deleted: async (event) => {
    const sub = event.data.object as Stripe.Subscription
    await db.updateTable('subscriptions')
      .set({ provider_status: 'canceled' })
      .where('provider_id', '=', sub.id)
      .execute()
  },
})

export default new Action({
  name: 'StripeWebhook',
  description: 'Handle Stripe webhook events',
  method: 'POST',
  async handle(request: RequestInstance) {
    const raw = (await request.rawBody?.()) ?? ''
    const sig = request.headers.get('stripe-signature') ?? ''
    const secret = services?.stripe?.webhookSecret
    if (!secret) {
      log.error('[billing:webhook] STRIPE_WEBHOOK_SECRET is not configured')
      return response.json({ error: 'Webhook not configured' }, 503)
    }

    // Separate signature verification (400: do not retry) from handler/DB
    // execution (500: Stripe retries transient outages so upgrades are not lost).
    let event: Awaited<ReturnType<typeof constructEvent>>
    try {
      event = await constructEvent(raw, sig, secret)
    }
    catch (error) {
      log.warn('[billing:webhook] invalid signature', { message: error instanceof Error ? error.message : String(error) })
      return response.json({ error: 'Invalid signature' }, 400)
    }

    try {
      const result = await handleWebhookEvent(event)
      if (result.errors && result.errors.length > 0) {
        log.error('[billing:webhook] handler errors', { eventId: event.id, type: event.type, errors: result.errors })
        return response.json({ error: 'Webhook processing failed' }, 500)
      }
      return response.json({ received: true })
    }
    catch (error) {
      log.error('[billing:webhook] unhandled processing error', { eventId: event.id, type: event.type, error })
      return response.json({ error: 'Webhook processing failed' }, 500)
    }
  },
})

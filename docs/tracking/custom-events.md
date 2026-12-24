---
title: Custom events
description: Record product actions and use them in goals and funnels.
---

# Custom events

Custom events describe meaningful actions that are not page views, such as completing onboarding, starting checkout, or exporting a report.

## Send an event

After the tracker loads, call `window.analyticshq` with a stable event name and optional properties. Keep names short and product-oriented.

```js
window.analyticshq?.('Signup completed', {
  plan: 'pro',
  source: 'pricing',
})
```

Pages that cannot run script can tag markup instead: any element with `data-analyticshq-event="Signup completed"` sends that event on click, and its other `data-analyticshq-*` attributes become properties.

A native or desktop app sends events with the app client's `track()` instead. See [Desktop and mobile apps](/tracking/apps).

## Send an event from your server

Some things happen where there is no browser to report them: a payment settles, an import finishes, a key is used for the first time. Post those from your server with one of the site's read keys.

```bash
curl https://analyticshq.org/collect \
  -H "Authorization: Bearer $ANALYTICSHQ_READ_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"s": "YOUR_APP_ID", "e": "Payment settled", "u": "https://example.com/billing", "p": {"plan": "pro"}}'
```

Without the key, a request from an HTTP client is treated as a script and dropped. With it, the answer is `204` once the event is stored, and an error you can read otherwise: `401` for a key that is not this site's, `400` for a missing event name, a page view or a Web Vital, and `503` when it could not be stored.

A server event is a count. It has no visitor behind it, so it appears in the event report and counts towards goals, but it is not part of a session, a visitor total, or a funnel. Send the event from the page when you want to follow one visitor through several steps.

Framework integrations expose the same behavior through their typed helpers. For example, the Nuxt module auto-imports `useTsAnalytics()` and the Vue plugin provides a typed `track()` surface.

## Choose good event names

- Describe the outcome, not the click target.
- Keep the spelling and capitalization stable.
- Do not put email addresses, names, tokens, or free-form customer content in event properties.
- Use a property for a variant instead of creating a new event name for every variant.

## Use events in reports

Events appear in the dashboard event report. You can turn an event into a [goal](/reports/goals-funnels) or use multiple events and pages as ordered funnel steps.

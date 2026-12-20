/**
 * Offline ts-maps auto-mounter for the AnalyticsHQ Desktop Webview (`/__desktop/vendor/desktop-map.js`).
 * Watches `[data-desktop-map]` hosts, mounts via `/__desktop/vendor/ahq-map.js` using 100% local
 * assets (`ts-maps.js`, `ts-maps.css`, `world-countries.geojson`), syncs reactive data attributes
 * whenever the active tab/site/range updates, and cleans up deterministically when unmounted.
 */
import { mountShowcaseMap } from '/__desktop/vendor/ahq-map.js'

const mounted = new Map()

function readJson(el, attr, fallback) {
  try {
    const raw = el.getAttribute(attr)
    return raw ? JSON.parse(raw) : fallback
  }
  catch {
    return fallback
  }
}

function syncHost(host) {
  const totals = readJson(host, 'data-map-totals', {})
  const names = readJson(host, 'data-map-names', {})
  const livePoints = readJson(host, 'data-map-live', [])
  const metricLabel = host.getAttribute('data-map-metric') || 'views'

  let entry = mounted.get(host)
  if (!entry) {
    const controller = mountShowcaseMap(host, {
      vendorBase: '/__desktop/vendor',
      totals,
      names,
      livePoints,
      metricLabel,
    })
    const root = host.closest('[data-desktop-map-root]')
    if (root) {
      root.addEventListener('click', (ev) => {
        const btn = ev.target?.closest?.('[data-map-region]')
        if (!btn) return
        const region = btn.getAttribute('data-map-region')
        if (!region) return
        for (const item of root.querySelectorAll('[data-map-region]')) {
          const on = item.getAttribute('data-map-region') === region
          item.setAttribute('aria-pressed', on ? 'true' : 'false')
          item.classList.toggle('hq-nav-active', on)
        }
        controller.setRegion(region)
      })
    }
    const attrObserver = new MutationObserver(() => {
      controller.update({
        totals: readJson(host, 'data-map-totals', {}),
        names: readJson(host, 'data-map-names', {}),
        livePoints: readJson(host, 'data-map-live', []),
      })
    })
    attrObserver.observe(host, {
      attributes: true,
      attributeFilter: ['data-map-totals', 'data-map-names', 'data-map-live'],
    })
    entry = { controller, attrObserver }
    mounted.set(host, entry)
  }
  else {
    entry.controller.update({ totals, names, livePoints })
  }
}

function sweep() {
  for (const [host, entry] of mounted.entries()) {
    if (!host.isConnected) {
      entry.attrObserver.disconnect()
      entry.controller.destroy()
      mounted.delete(host)
    }
  }
  for (const host of document.querySelectorAll('[data-desktop-map]'))
    syncHost(host)
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', sweep, { once: true })
else
  sweep()

if (typeof MutationObserver !== 'undefined') {
  new MutationObserver(() => sweep()).observe(document.body, { childList: true, subtree: true })
}

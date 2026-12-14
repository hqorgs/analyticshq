/**
 * Declarative auto-mounter for `[data-ahq-map-showcase]` marketing showcases.
 *
 * Zero cost on pages without a showcase container: only imports `/vendor/ahq-map.js`
 * when a `[data-ahq-map-showcase]` element is present in the document. Watches `<main>`
 * for SPA router swaps so navigating onto or away from showcase pages mounts and
 * destroys maps deterministically with zero leaks.
 */

const active = new Map()
let loadModulePromise = null

function loadMapModule() {
  if (!loadModulePromise)
    loadModulePromise = import('/vendor/ahq-map.js')
  return loadModulePromise
}

function parseJson(el, attr, fallback) {
  try {
    const raw = el.getAttribute(attr)
    return raw ? JSON.parse(raw) : fallback
  }
  catch {
    return fallback
  }
}

async function mountNode(host) {
  if (active.has(host) || !host.isConnected) return
  const root = host.closest('[data-ahq-showcase-root]') || host.parentElement || host
  const state = { controller: null, pollTimer: null, selected: '', activeRegion: 'world', destroyed: false }
  active.set(host, state)

  const totals = parseJson(host, 'data-map-totals', {})
  const names = parseJson(host, 'data-map-names', {})
  const livePoints = parseJson(host, 'data-map-live', [])
  const metricLabel = host.getAttribute('data-map-metric') || 'visitors'
  const liveUrl = host.getAttribute('data-map-live-url') || ''

  const selChip = root.querySelector('[data-map-selection]')
  const selLabel = root.querySelector('[data-map-selection-label]')
  const resetBtn = root.querySelector('[data-map-reset]')
  const liveCountEl = root.querySelector('[data-live-count]')

  function syncSelectionUI(code, label) {
    state.selected = code || ''
    for (const row of root.querySelectorAll('[data-map-country]')) {
      const c = row.getAttribute('data-map-country')
      const on = Boolean(state.selected && c === state.selected)
      row.classList.toggle('is-selected', on)
      row.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
    if (selChip) {
      if (state.selected) {
        selChip.hidden = false
        if (selLabel) selLabel.textContent = label || names[state.selected] || state.selected
      }
      else {
        selChip.hidden = true
      }
    }
  }

  function toggleCountry(code, label) {
    const next = state.selected === code ? '' : code
    syncSelectionUI(next, next ? (label || names[next] || next) : '')
    state.controller?.selectCountry(next)
  }

  function setRegion(key) {
    state.activeRegion = key
    syncSelectionUI('', '')
    for (const btn of root.querySelectorAll('[data-map-region]')) {
      const on = btn.getAttribute('data-map-region') === key
      btn.classList.toggle('ahq-map-on', on)
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
    state.controller?.setRegion(key)
  }

  // Bind region pills
  for (const btn of root.querySelectorAll('[data-map-region]')) {
    btn.addEventListener('click', () => {
      const reg = btn.getAttribute('data-map-region')
      if (reg) setRegion(reg)
    })
  }

  // Bind interactive breakdown rows
  for (const row of root.querySelectorAll('[data-map-country]')) {
    row.addEventListener('click', () => {
      const code = row.getAttribute('data-map-country')
      const label = row.getAttribute('data-map-country-name') || names[code] || code
      if (code) toggleCountry(code, label)
    })
  }

  // Bind granularity tabs (Country | Region | City) on geography showcase
  for (const tab of root.querySelectorAll('[data-geo-tab]')) {
    tab.addEventListener('click', () => {
      const kind = tab.getAttribute('data-geo-tab')
      for (const b of root.querySelectorAll('[data-geo-tab]')) {
        const on = b.getAttribute('data-geo-tab') === kind
        b.classList.toggle('ahq-map-on', on)
        b.setAttribute('aria-selected', on ? 'true' : 'false')
      }
      for (const panel of root.querySelectorAll('[data-geo-panel]')) {
        panel.hidden = panel.getAttribute('data-geo-panel') !== kind
      }
    })
  }

  resetBtn?.addEventListener('click', () => setRegion('world'))

  try {
    const { mountShowcaseMap } = await loadMapModule()
    if (state.destroyed || !host.isConnected) return
    state.controller = mountShowcaseMap(host, {
      totals,
      names,
      livePoints,
      metricLabel,
      onSelectCountry: (code, label) => toggleCountry(code, label),
    })

    // Optional live demo feed refresh for /features/real-time
    if (liveUrl) {
      const refreshLive = async () => {
        if (state.destroyed || !host.isConnected) return
        try {
          const res = await fetch(liveUrl, { credentials: 'omit' })
          if (!res.ok) return
          const body = await res.json()
          const visitors = Number(body?.activeVisitors ?? body?.visitors ?? 0)
          const pts = Array.isArray(body?.livePoints) ? body.livePoints : null
          if (visitors > 0 && liveCountEl)
            liveCountEl.textContent = `${visitors.toLocaleString()} online now`
          if (pts && pts.length)
            state.controller?.update({ livePoints: pts })
        }
        catch {
          // Keep curated sample data on network error or offline view
        }
      }
      void refreshLive()
      state.pollTimer = window.setInterval(refreshLive, 30_000)
    }
  }
  catch {
    // Breakdown list remains fully interactive/readable even if map fails
  }
}

function sweep() {
  // Destroy maps whose host element was removed during an SPA swap
  for (const [host, state] of active.entries()) {
    if (!host.isConnected) {
      state.destroyed = true
      if (state.pollTimer) window.clearInterval(state.pollTimer)
      state.controller?.destroy()
      active.delete(host)
    }
  }
  for (const host of document.querySelectorAll('[data-ahq-map-showcase]'))
    void mountNode(host)
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', sweep, { once: true })
else
  sweep()

// Observe `<main>` swaps from stx-router so SPA navigations mount & clean up automatically
const mainEl = document.querySelector('main')
if (mainEl && typeof MutationObserver !== 'undefined') {
  new MutationObserver(() => sweep()).observe(mainEl, { childList: true, subtree: false })
}
window.addEventListener('popstate', sweep)

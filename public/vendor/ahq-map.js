/**
 * Shared, privacy-first `ts-maps` showcase controller for AnalyticsHQ
 * (Marketing feature pages, Homepage showcase, and Desktop Webview).
 *
 * 100% same-origin vendored assets, zero third-party tiles or geocoders,
 * true IntersectionObserver lazy loading, cooperative gestures (no page
 * scroll-jacking), keyboard support, light/dark CSS token reactivity, and
 * deterministic observer/map cleanup.
 */

const MICRO_CENTROIDS = {
  SG: [1.35, 103.82],
  HK: [22.32, 114.17],
  MT: [35.9, 14.45],
  MC: [43.74, 7.42],
  BH: [26.07, 50.56],
  MO: [22.2, 113.55],
  LU: [49.61, 6.13],
  CY: [35.12, 33.43],
  AD: [42.51, 1.52],
  LI: [47.16, 9.55],
  SM: [43.94, 12.46],
}

const REGION_BOUNDS = {
  world: [[-58, -180], [84, 180]],
  na: [[12, -168], [72, -52]],
  eu: [[34, -12], [71, 42]],
  apac: [[-48, 65], [56, 179]],
  latam: [[-56, -116], [24, -34]],
}

function metricUnit(label, count) {
  const s = String(label || 'visitors').trim()
  if (count !== 1) return s
  if (s === 'visitors') return 'visitor'
  if (s === 'views') return 'view'
  if (s === 'pageviews') return 'pageview'
  if (s.endsWith('s') && s.length > 2) return s.slice(0, -1)
  return s
}

function flagOf(code) {
  if (!code || code.length !== 2) return ''
  const upper = code.toUpperCase()
  return String.fromCodePoint(0x1F1E6 + upper.charCodeAt(0) - 65, 0x1F1E6 + upper.charCodeAt(1) - 65)
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function computeCentroids(features) {
  const centroids = {}
  for (const f of features) {
    const g = f.geometry
    if (!g) continue
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
    let best = null
    let bestArea = 0
    for (const poly of polys) {
      const ring = poly[0] || []
      let a = 0
      let cx = 0
      let cy = 0
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
        a += cross
        cx += (ring[j][0] + ring[i][0]) * cross
        cy += (ring[j][1] + ring[i][1]) * cross
      }
      if (!a) continue
      const lat = cy / (3 * a)
      const weighted = Math.abs(a / 2) * Math.cos((lat * Math.PI) / 180)
      if (weighted > bestArea) {
        bestArea = weighted
        best = [lat, cx / (3 * a)]
      }
    }
    if (best) centroids[f.id] = best
  }
  return centroids
}

function ensureStylesheet(href) {
  if (document.querySelector(`link[href="${href}"]`)) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  document.head.appendChild(link)
}

/**
 * Mount a lazy-loaded interactive `ts-maps` showcase on `host`.
 * Returns a `{ update, setRegion, selectCountry, destroy }` controller.
 */
export function mountShowcaseMap(host, initialConfig = {}) {
  const vendorBase = initialConfig.vendorBase || '/vendor'
  let cfg = {
    totals: {},
    names: {},
    livePoints: [],
    metricLabel: 'visitors',
    selectedCountry: '',
    showControls: true,
    onSelectCountry: null,
    ...initialConfig,
  }

  let destroyed = false
  let initialized = false
  let map = null
  let sphereLayer = null
  let graticuleLayer = null
  let geoLayer = null
  let microLayer = null
  let liveLayer = null
  let resizeObserver = null
  let themeObserver = null
  let colorSchemeQuery = null
  let onColorSchemeChange = null
  let io = null
  let world = null
  let centroids = {}
  let modRef = null

  function resolveIsDark() {
    try {
      const root = document.documentElement
      const attr = root.getAttribute('data-theme')
      if (attr === 'dark') return true
      if (attr === 'light') return false
      if (root.classList.contains('dark')) return true
      return window.matchMedia('(prefers-color-scheme: dark)').matches
    }
    catch { return true }
  }

  function syncTheme() {
    if (!map || destroyed) return
    const dark = resolveIsDark()
    if (typeof map.setTheme === 'function')
      map.setTheme(dark ? 'dark' : 'light')
    else if (map.getContainer)
      map.getContainer().classList.toggle('tsmap-dark', dark)
    renderLayers()
  }

  function reducedMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches }
    catch { return false }
  }

  function sumValues(obj) {
    return Object.values(obj || {}).reduce((acc, n) => acc + (Number(n) || 0), 0)
  }

  function styleFor(f) {
    const totals = cfg.totals || {}
    const values = Object.values(totals).map(Number).filter(n => n > 0)
    const max = values.length ? Math.max(...values) : 1
    const n = Number(totals[f.id]) || 0
    const isSelected = Boolean(cfg.selectedCountry && cfg.selectedCountry === f.id)
    const dimmed = Boolean(cfg.selectedCountry && cfg.selectedCountry !== f.id)
    return {
      color: isSelected ? 'var(--text, var(--ink, currentColor))' : 'var(--map-stroke, var(--bg, var(--void, #0a0c0e)))',
      weight: isSelected ? 1.5 : 0.7,
      fillColor: n
        ? `color-mix(in srgb, var(--accent) ${Math.round((0.32 + Math.sqrt(n / max) * 0.68) * 100)}%, var(--map-land, color-mix(in srgb, var(--ink, var(--text, #888)) 14%, var(--surface, var(--bg, #101317)))))`
        : 'var(--map-land, color-mix(in srgb, var(--ink, var(--text, #888)) 14%, var(--surface, var(--bg, #101317))))',
      fillOpacity: dimmed ? 0.35 : 1,
    }
  }

  function tooltipHtml(code, n, totalSum) {
    const label = (cfg.names && cfg.names[code]) || code
    const pct = totalSum > 0 && n > 0 ? `${Math.round((n / totalSum) * 1000) / 10}%` : ''
    const fl = flagOf(code)
    const liveMatch = (cfg.livePoints || []).filter(p => p.country === code).reduce((s, p) => s + (Number(p.visitors) || 0), 0)
    const liveBadge = liveMatch > 0 ? `<div style="margin-top:2px;font-size:11px;opacity:.85">${liveMatch} online now</div>` : ''
    return `<div style="font-variant-numeric:tabular-nums"><strong>${escapeHtml(fl ? `${fl} ${label}` : label)}</strong><div style="font-size:12px;opacity:.9">${n.toLocaleString()} ${escapeHtml(metricUnit(cfg.metricLabel, n))}${pct ? ` (${pct})` : ''}</div>${liveBadge}</div>`
  }

  function renderLayers() {
    if (!map || !world || !modRef) return
    const { GeoJSON, CircleMarker, Marker, DivIcon, LayerGroup, createWorldSphereGeoJSON, createGraticuleGeoJSON } = modRef
    const totalSum = sumValues(cfg.totals)

    if (sphereLayer) sphereLayer.remove()
    if (graticuleLayer) graticuleLayer.remove()
    if (geoLayer) geoLayer.remove()
    if (microLayer) microLayer.remove()
    if (liveLayer) liveLayer.remove()

    if (createWorldSphereGeoJSON) {
      sphereLayer = new GeoJSON(createWorldSphereGeoJSON({ minLat: -58, maxLat: 84, step: 4 }), {
        interactive: false,
        style: {
          color: 'var(--line, var(--border, rgba(148, 163, 184, 0.25)))',
          weight: 0.9,
          opacity: 0.65,
          fillColor: 'var(--surface, var(--panel, rgba(15, 23, 42, 0.35)))',
          fillOpacity: 0.45,
        },
      }).addTo(map)
    }
    if (createGraticuleGeoJSON) {
      graticuleLayer = new GeoJSON(createGraticuleGeoJSON({ minLat: -58, maxLat: 84, latitudes: [-30, 0, 30, 60], longitudes: [-120, -60, 0, 60, 120], step: 6 }), {
        interactive: false,
        style: feat => ({
          color: 'var(--line, var(--border, rgba(148, 163, 184, 0.25)))',
          weight: feat?.properties?.kind === 'parallel' && feat?.properties?.value === 0 ? 0.8 : 0.55,
          opacity: feat?.properties?.kind === 'parallel' && feat?.properties?.value === 0 ? 0.55 : 0.32,
          dashArray: feat?.properties?.kind === 'parallel' && feat?.properties?.value === 0 ? '4 4' : '2 5',
          fill: false,
        }),
      }).addTo(map)
    }

    const names = { ...(cfg.names || {}) }
    for (const f of world.features)
      names[f.id] = names[f.id] || (f.properties && f.properties.name) || f.id

    geoLayer = new GeoJSON(world, { style: styleFor }).addTo(map)
    geoLayer.eachLayer((l) => {
      const code = String(l.feature && l.feature.id)
      const n = Number(cfg.totals?.[code]) || 0
      if (l.bindTooltip)
        l.bindTooltip(tooltipHtml(code, n, totalSum), { sticky: true })
      if (l.on) {
        l.on('pointerover', () => {
          if (l.setStyle) l.setStyle({ weight: 1.4, color: 'var(--text, var(--ink, currentColor))' })
          if (l.bringToFront) l.bringToFront()
        })
        l.on('pointerout', () => {
          if (l.setStyle && l.feature) l.setStyle(styleFor(l.feature))
        })
        if (n && typeof cfg.onSelectCountry === 'function') {
          l.on('click', () => cfg.onSelectCountry(code, names[code] || code))
        }
      }
    })

    // Clickable proportional CircleMarkers for micro-countries omitted at 110m (SG, HK, etc.)
    microLayer = new LayerGroup().addTo(map)
    const vals = Object.values(cfg.totals || {}).map(Number).filter(n => n > 0)
    const maxVal = vals.length ? Math.max(...vals) : 1
    for (const [code, coords] of Object.entries(MICRO_CENTROIDS)) {
      const n = Number(cfg.totals?.[code]) || 0
      if (!n || !CircleMarker) continue
      const dot = new CircleMarker(coords, {
        radius: Math.round(4 + 4 * Math.sqrt(n / maxVal)),
        color: 'var(--bg, var(--void, #0a0c0e))',
        weight: 1,
        fillColor: 'var(--accent)',
        fillOpacity: 1,
      })
      if (dot.bindTooltip)
        dot.bindTooltip(tooltipHtml(code, n, totalSum), { sticky: true })
      if (typeof cfg.onSelectCountry === 'function' && dot.on)
        dot.on('click', () => cfg.onSelectCountry(code, names[code] || code))
      microLayer.addLayer(dot)
    }

    // Live pulsing visitor pins
    liveLayer = new LayerGroup().addTo(map)
    const live = Array.isArray(cfg.livePoints) ? cfg.livePoints : []
    const topLive = Math.max(1, ...live.map(l => Number(l.visitors) || 0))
    for (const pt of live) {
      const at = (Array.isArray(pt.at) && pt.at.length === 2 ? pt.at : null) || centroids[pt.country] || MICRO_CENTROIDS[pt.country]
      if (!at || !Marker || !DivIcon) continue
      const size = Math.round(9 + 7 * Math.sqrt((Number(pt.visitors) || 0) / topLive))
      const place = pt.label || names[pt.country] || pt.country
      const who = `${flagOf(pt.country)} ${place}: ${pt.visitors} online now`.trim()
      const pin = new Marker(at, {
        icon: new DivIcon({ className: 'ahq-live-pin live-pin', html: '<i></i>', iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
        keyboard: true,
        title: who,
        alt: who,
      })
      if (pin.bindTooltip) pin.bindTooltip(who)
      if (typeof cfg.onSelectCountry === 'function' && pin.on)
        pin.on('click', () => cfg.onSelectCountry(pt.country, names[pt.country] || pt.country))
      liveLayer.addLayer(pin)
    }

    if (cfg.selectedCountry) {
      const targetLayer = geoLayer.getLayers ? geoLayer.getLayers().find(l => l.feature?.id === cfg.selectedCountry) : null
      if (targetLayer && targetLayer.getBounds) {
        map.fitBounds(targetLayer.getBounds(), { padding: [24, 24], maxZoom: 5, animate: !reducedMotion() })
      }
      else if (MICRO_CENTROIDS[cfg.selectedCountry]) {
        map.setView(MICRO_CENTROIDS[cfg.selectedCountry], 4.5, { animate: !reducedMotion() })
      }
    }
  }

  async function init() {
    if (initialized || destroyed) return
    initialized = true
    ensureStylesheet(`${vendorBase}/ts-maps.css`)
    try {
      const [mod, geo] = await Promise.all([
        import(`${vendorBase}/ts-maps.js`),
        fetch(`${vendorBase}/world-countries.geojson`).then(r => r.json()),
      ])
      if (destroyed) return
      modRef = mod
      world = geo
      centroids = computeCentroids(world.features || [])
      const { TsMap, NaturalEarthCRS, EPSG4326, ZoomControl, FullscreenControl } = mod
      host.style.setProperty('--tsmap-tile-bg', 'var(--map-ocean, var(--bg, #0a0c0e))')
      host.style.setProperty('--tsmap-surface', 'var(--surface, var(--panel, #101418))')
      host.style.setProperty('--tsmap-surface-hover', 'var(--surface-2, var(--bg, #161c22))')
      host.style.setProperty('--tsmap-fg', 'var(--ink, var(--text, #eef2f3))')
      host.style.setProperty('--tsmap-fg-muted', 'var(--muted, var(--text-2, #9aa5ab))')
      host.style.setProperty('--tsmap-fg-disabled', 'var(--faint, var(--text-3, #7c8990))')
      host.style.setProperty('--tsmap-divider', 'var(--line, var(--border))')
      host.style.setProperty('--tsmap-hairline', 'var(--line-strong, var(--border))')
      host.style.setProperty('--tsmap-accent', 'var(--accent)')
      host.style.setProperty('--tsmap-shadow', 'var(--shadow-card, 0 2px 8px rgba(0, 0, 0, 0.25))')
      host.style.setProperty('--tsmap-shadow-lg', 'var(--shadow-pop, 0 12px 32px rgba(0, 0, 0, 0.35))')
      map = new TsMap(host, {
        crs: NaturalEarthCRS || EPSG4326,
        zoomControl: false,
        attributionControl: false,
        dragging: true,
        scrollWheelZoom: true,
        doubleClickZoom: true,
        pinchZoom: true,
        keyboard: true,
        cooperativeGestures: true,
        minZoom: 1,
        maxZoom: 6.5,
        zoomSnap: 0.25,
        maxBounds: [[-70, -195], [85, 195]],
        theme: resolveIsDark() ? 'dark' : 'light',
      })
      if (cfg.showControls !== false) {
        if (ZoomControl) new ZoomControl({ position: 'topright' }).addTo(map)
        if (FullscreenControl) new FullscreenControl({ position: 'topright' }).addTo(map)
      }
      map.fitBounds(REGION_BOUNDS.world, { animate: false })
      syncTheme()
      if (typeof MutationObserver !== 'undefined') {
        themeObserver = new MutationObserver(() => syncTheme())
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })
      }
      if (typeof window !== 'undefined' && window.matchMedia) {
        colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
        onColorSchemeChange = () => syncTheme()
        colorSchemeQuery.addEventListener?.('change', onColorSchemeChange)
      }
      if (typeof ResizeObserver !== 'undefined' && map.invalidateSize) {
        resizeObserver = new ResizeObserver(() => {
          if (!destroyed && map) map.invalidateSize({ animate: false })
        })
        resizeObserver.observe(host)
      }
    }
    catch {
      // Fail silently; SSR breakdown list stays usable.
    }
  }

  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) {
        io?.disconnect()
        io = null
        void init()
      }
    }, { rootMargin: '240px 0px' })
    io.observe(host)
  }
  else {
    void init()
  }

  return {
    update(next = {}) {
      cfg = { ...cfg, ...next }
      if (initialized && !destroyed) renderLayers()
    },
    setRegion(key) {
      cfg.selectedCountry = ''
      if (map && REGION_BOUNDS[key]) {
        map.fitBounds(REGION_BOUNDS[key], { animate: !reducedMotion() })
        renderLayers()
      }
    },
    selectCountry(code) {
      cfg.selectedCountry = code || ''
      if (initialized && !destroyed) {
        if (!code && map) map.fitBounds(REGION_BOUNDS.world, { animate: !reducedMotion() })
        renderLayers()
      }
    },
    destroy() {
      destroyed = true
      io?.disconnect()
      resizeObserver?.disconnect()
      themeObserver?.disconnect()
      if (colorSchemeQuery && onColorSchemeChange)
        colorSchemeQuery.removeEventListener?.('change', onColorSchemeChange)
      try { map?.remove() }
      catch {}
      map = null
    },
  }
}

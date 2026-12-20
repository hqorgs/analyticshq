/**
 * Generates `resources/native/world-paths.ts` from `public/vendor/world-countries.geojson`
 * using Tom Patterson's Natural Earth I pseudocylindrical projection so native macOS and
 * mobile SVG maps render with accurate continent proportions, curved globe silhouette,
 * curved graticules, zero edge clipping, and exact region zoom viewBoxes.
 *
 * Usage: bun scripts/generate-native-world-paths.ts
 */

const DEG2RAD = Math.PI / 180

// Natural Earth I polynomial coefficients (Savric et al., 2011)
const A0 = 0.8707
const A1 = -0.131979
const A2 = -0.013791
const A3 = 0.003971
const A4 = -0.001529

const B0 = 1.007226
const B1 = 0.015085
const B2 = -0.044475
const B3 = 0.028874
const B4 = -0.005916

const LAT_MIN = -58
const LAT_MAX = 84
const VIEW_W = 800
const VIEW_H = 380
const PAD_X = 16

function projectNaturalEarthRaw(latDeg: number, lonDeg: number): [number, number] {
  const lat = Math.max(LAT_MIN, Math.min(LAT_MAX, latDeg))
  const lon = Math.max(-180, Math.min(180, lonDeg))
  const phi = lat * DEG2RAD
  const lam = lon * DEG2RAD
  const phi2 = phi * phi
  const phi4 = phi2 * phi2
  const x = lam * (A0 + phi2 * (A1 + phi2 * (A2 + phi4 * phi2 * (A3 + phi2 * A4))))
  const y = phi * (B0 + phi2 * (B1 + phi4 * (B2 + phi2 * (B3 + phi2 * B4))))
  return [x, y]
}

const MAX_RAW_X = A0 * Math.PI
const [, RAW_Y_NORTH] = projectNaturalEarthRaw(LAT_MAX, 0)
const [, RAW_Y_SOUTH] = projectNaturalEarthRaw(LAT_MIN, 0)
const RAW_W = MAX_RAW_X * 2
const RAW_H = RAW_Y_NORTH - RAW_Y_SOUTH

// Isotropic scaling centered cleanly inside 800x380 so continent shapes are never stretched.
const USABLE_W = VIEW_W - PAD_X * 2
const SCALE = Math.min(USABLE_W / RAW_W, (VIEW_H - 28) / RAW_H)
const OFFSET_X = VIEW_W / 2
const OFFSET_Y = (VIEW_H - RAW_H * SCALE) / 2 + RAW_Y_NORTH * SCALE

function r1(n: number): number {
  return Math.round(n * 2) / 2
}

function projectSvg(latDeg: number, lonDeg: number): [number, number] {
  const [rx, ry] = projectNaturalEarthRaw(latDeg, lonDeg)
  return [r1(OFFSET_X + rx * SCALE), r1(OFFSET_Y - ry * SCALE)]
}

function ringToSvgPath(ring: number[][]): string {
  const pts: Array<[number, number]> = []
  for (const coord of ring) {
    const [x, y] = projectSvg(coord[1], coord[0])
    const prev = pts[pts.length - 1]
    if (!prev || prev[0] !== x || prev[1] !== y)
      pts.push([x, y])
  }
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1])
    pts.pop()
  if (pts.length < 3)
    return ''
  return `M${pts.map(([x, y]) => `${x} ${y}`).join('L')}Z`
}

function polygonCentroidLatLon(ring: number[][]): { lat: number, lon: number, area: number } | null {
  let a = 0
  let cx = 0
  let cy = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const x0 = Math.max(-180, Math.min(180, ring[j][0]))
    const y0 = Math.max(LAT_MIN, Math.min(LAT_MAX, ring[j][1]))
    const x1 = Math.max(-180, Math.min(180, ring[i][0]))
    const y1 = Math.max(LAT_MIN, Math.min(LAT_MAX, ring[i][1]))
    const cross = x0 * y1 - x1 * y0
    a += cross
    cx += (x0 + x1) * cross
    cy += (y0 + y1) * cross
  }
  if (!a)
    return null
  const lat = cy / (3 * a)
  const lon = cx / (3 * a)
  const weighted = Math.abs(a / 2) * Math.cos(lat * DEG2RAD)
  return { lat, lon, area: weighted }
}

function buildOceanPath(): string {
  const pts: Array<[number, number]> = []
  for (let lon = -180; lon <= 180; lon += 10)
    pts.push(projectSvg(LAT_MAX, lon))
  for (let lat = LAT_MAX - 4; lat >= LAT_MIN; lat -= 4)
    pts.push(projectSvg(lat, 180))
  for (let lon = 170; lon >= -180; lon -= 10)
    pts.push(projectSvg(LAT_MIN, lon))
  for (let lat = LAT_MIN + 4; lat <= LAT_MAX; lat += 4)
    pts.push(projectSvg(lat, -180))
  return `M${pts.map(([x, y]) => `${x} ${y}`).join('L')}Z`
}

function buildGraticules(): Array<{ d: string, isEquator: boolean }> {
  const items: Array<{ d: string, isEquator: boolean }> = []
  for (const lat of [-30, 0, 30, 60]) {
    const pts: Array<[number, number]> = []
    for (let lon = -180; lon <= 180; lon += 10)
      pts.push(projectSvg(lat, lon))
    items.push({
      d: `M${pts.map(([x, y]) => `${x} ${y}`).join('L')}`,
      isEquator: lat === 0,
    })
  }
  for (const lon of [-120, -60, 0, 60, 120]) {
    const pts: Array<[number, number]> = []
    for (let lat = LAT_MIN; lat <= LAT_MAX; lat += 4)
      pts.push(projectSvg(lat, lon))
    items.push({
      d: `M${pts.map(([x, y]) => `${x} ${y}`).join('L')}`,
      isEquator: false,
    })
  }
  return items
}

function computeRegionViewBox(minLat: number, maxLat: number, minLon: number, maxLon: number, pad = 12): {
  viewBox: string
  vx: number
  vy: number
  vw: number
  vh: number
} {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let lat = minLat; lat <= maxLat; lat += 4) {
    for (const lon of [minLon, (minLon + maxLon) / 2, maxLon]) {
      const [x, y] = projectSvg(lat, lon)
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  minX = Math.max(0, minX - pad)
  maxX = Math.min(VIEW_W, maxX + pad)
  minY = Math.max(0, minY - pad)
  maxY = Math.min(VIEW_H, maxY + pad)

  let w = maxX - minX
  let h = maxY - minY
  const targetRatio = VIEW_W / VIEW_H
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  if (w / h > targetRatio)
    h = w / targetRatio
  else
    w = h * targetRatio

  let vx = Math.round(cx - w / 2)
  let vy = Math.round(cy - h / 2)
  const vw = Math.round(Math.min(VIEW_W, w))
  const vh = Math.round(Math.min(VIEW_H, h))
  vx = Math.max(0, Math.min(VIEW_W - vw, vx))
  vy = Math.max(0, Math.min(VIEW_H - vh, vy))
  return { viewBox: `${vx} ${vy} ${vw} ${vh}`, vx, vy, vw, vh }
}

const MICRO_COORDS: Record<string, [number, number]> = {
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

const geo = await Bun.file('public/vendor/world-countries.geojson').json() as {
  features: Array<{
    id: string
    properties?: { name?: string }
    geometry?: { type: string, coordinates: any }
  }>
}

const countries: Array<{ id: string, name: string, d: string, cx: number, cy: number }> = []
const centroids: Record<string, [number, number]> = {}

for (const f of geo.features) {
  if (!f.id || f.id === 'AQ' || !f.geometry)
    continue
  const polys = f.geometry.type === 'Polygon'
    ? [f.geometry.coordinates]
    : f.geometry.type === 'MultiPolygon'
      ? f.geometry.coordinates
      : []

  const parts: string[] = []
  let best: { lat: number, lon: number, area: number } | null = null
  for (const poly of polys) {
    const outer = poly[0]
    if (!Array.isArray(outer) || outer.length < 3)
      continue
    const pathPart = ringToSvgPath(outer)
    if (pathPart)
      parts.push(pathPart)
    const c = polygonCentroidLatLon(outer)
    if (c && (!best || c.area > best.area))
      best = c
  }
  if (!parts.length || !best)
    continue

  const [cx, cy] = projectSvg(best.lat, best.lon)
  countries.push({
    id: f.id,
    name: f.properties?.name || f.id,
    d: parts.join(''),
    cx,
    cy,
  })
  centroids[f.id] = [Math.round(best.lat * 100) / 100, Math.round(best.lon * 100) / 100]
}

const microMarkers = Object.entries(MICRO_COORDS).map(([id, [lat, lon]]) => {
  const [cx, cy] = projectSvg(lat, lon)
  if (!centroids[id])
    centroids[id] = [lat, lon]
  return { id, cx, cy }
})

const oceanPath = buildOceanPath()
const graticules = buildGraticules()

const regions = [
  { id: 'world', label: 'World', shortLabel: 'World', viewBox: '0 0 800 380', vx: 0, vy: 0, vw: 800, vh: 380, lat: 20, lon: 10, latDelta: 110, lonDelta: 220 },
  { id: 'na', label: 'N. America', shortLabel: 'NA', ...computeRegionViewBox(12, 70, -158, -54, 10), lat: 41, lon: -98, latDelta: 48, lonDelta: 72 },
  { id: 'eu', label: 'Europe', shortLabel: 'EU', ...computeRegionViewBox(34, 68, -12, 40, 10), lat: 51, lon: 14, latDelta: 28, lonDelta: 44 },
  { id: 'apac', label: 'APAC', shortLabel: 'APAC', ...computeRegionViewBox(-45, 48, 68, 178, 8), lat: 8, lon: 120, latDelta: 72, lonDelta: 88 },
  { id: 'latam', label: 'LatAm', shortLabel: 'LatAm', ...computeRegionViewBox(-54, 24, -112, -34, 8), lat: -15, lon: -66, latDelta: 66, lonDelta: 60 },
]

const out = `/**
 * Pre-projected Natural Earth I 110m country outlines (viewBox 0 0 800 380)
 * generated from public/vendor/world-countries.geojson via
 * \`bun scripts/generate-native-world-paths.ts\` for 100% offline native <Svg>
 * maps in macOS AppKit and iOS/Android Craft apps.
 */
export interface NativeWorldCountry {
  readonly id: string
  readonly name: string
  readonly d: string
  readonly cx: number
  readonly cy: number
}

export interface NativeMapGraticuleLine {
  readonly d: string
  readonly isEquator: boolean
}

export interface NativeMapRegion {
  readonly id: 'world' | 'na' | 'eu' | 'apac' | 'latam'
  readonly label: string
  readonly shortLabel: string
  readonly viewBox: string
  readonly vx: number
  readonly vy: number
  readonly vw: number
  readonly vh: number
  readonly lat: number
  readonly lon: number
  readonly latDelta: number
  readonly lonDelta: number
}

export const NATIVE_MAP_VIEWBOX = '0 0 800 380'

export const NATIVE_MAP_OCEAN_PATH = ${JSON.stringify(oceanPath)}

export const NATIVE_MAP_GRATICULE_PATHS: readonly NativeMapGraticuleLine[] = ${JSON.stringify(graticules)}

export const NATIVE_MAP_REGIONS: readonly NativeMapRegion[] = ${JSON.stringify(regions)}

export const NATIVE_WORLD_COUNTRIES: readonly NativeWorldCountry[] = ${JSON.stringify(countries)}

export const NATIVE_MICRO_MARKERS: readonly { readonly id: string, readonly cx: number, readonly cy: number }[] = ${JSON.stringify(microMarkers)}

export const NATIVE_COUNTRY_CENTROIDS: Readonly<Record<string, readonly [number, number]>> = ${JSON.stringify(centroids)}

export function countryFlagEmoji(code: string): string {
  const upper = String(code || '').trim().toUpperCase()
  if (upper.length !== 2)
    return ''
  const a = upper.charCodeAt(0)
  const b = upper.charCodeAt(1)
  if (a < 65 || a > 90 || b < 65 || b > 90)
    return ''
  return String.fromCodePoint(0x1F1E6 + a - 65, 0x1F1E6 + b - 65)
}
`

await Bun.write('resources/native/world-paths.ts', out)
console.log(`Generated resources/native/world-paths.ts (${countries.length} countries, ${graticules.length} graticules, ${regions.length} regions)`)
for (const r of regions)
  console.log(`  region ${r.id}: viewBox="${r.viewBox}"`)

export {}

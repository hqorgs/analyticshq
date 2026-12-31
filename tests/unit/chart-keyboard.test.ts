import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import crosswind from '../../config/css'

/*
 * The traffic chart's tooltips used to answer a pointer only: each bucket was a
 * transparent column that showed its tooltip on :hover, with nothing a keyboard
 * could reach (hqorgs/analyticshq#104, criterion 3). The chart is now one tab
 * stop, the arrow keys walk the buckets, and a focused bucket shows the same
 * tooltip under the app's focus ring. The date range picker's Escape also hands
 * focus back to its trigger, as the site switcher already did.
 */

const ROOT = join(import.meta.dir, '../..')
const dashboard = readFileSync(join(ROOT, 'resources/views/dashboard.stx'), 'utf8')
const picker = readFileSync(join(ROOT, 'resources/components/DateRangePicker.stx'), 'utf8')
const dashboardCss = (crosswind.preflights ?? []).map(e => e.getCSS()).join('\n')

/** A function's source from a client script, transpiled the way stx ships it. */
function clientFunction(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`)
  if (start < 0)
    throw new Error(`${name} is not in the file`)
  const end = source.indexOf('\n}\n', start)
  return new Bun.Transpiler({ loader: 'ts' }).transformSync(source.slice(start, end + 2))
}

interface FakeCol { tabIndex: number, focused: boolean, focus: () => void }
interface FakeKey { key: string, target: FakeCol, currentTarget: { children: FakeCol[] }, prevented: boolean, preventDefault: () => void }

// eslint-disable-next-line no-new-func
const moveChartFocus: (e: FakeKey) => void = new Function(`${clientFunction(dashboard, 'moveChartFocus')}\nreturn moveChartFocus`)()

function chart(count: number): FakeCol[] {
  return Array.from({ length: count }, (_, i) => {
    const col: FakeCol = { tabIndex: i === count - 1 ? 0 : -1, focused: false, focus: () => { col.focused = true } }
    return col
  })
}

function press(cols: FakeCol[], from: number, key: string): FakeKey {
  const e: FakeKey = { key, target: cols[from], currentTarget: { children: cols }, prevented: false, preventDefault: () => { e.prevented = true } }
  moveChartFocus(e)
  return e
}

const stops = (cols: FakeCol[]): number[] => cols.flatMap((c, i) => c.tabIndex === 0 ? [i] : [])

describe('traffic chart: keyboard', () => {
  test('Left and Right step one bucket and move the single tab stop with them', () => {
    const cols = chart(7)
    expect(press(cols, 6, 'ArrowLeft').prevented).toBe(true)
    expect(cols[5].focused).toBe(true)
    expect(stops(cols)).toEqual([5])
    press(cols, 5, 'ArrowRight')
    expect(cols[6].focused).toBe(true)
    expect(stops(cols)).toEqual([6])
  })

  test('Home and End jump to the ends', () => {
    const cols = chart(30)
    press(cols, 29, 'Home')
    expect(cols[0].focused).toBe(true)
    expect(stops(cols)).toEqual([0])
    press(cols, 0, 'End')
    expect(cols[29].focused).toBe(true)
    expect(stops(cols)).toEqual([29])
  })

  test('the ends hold, and the key is still kept from scrolling the page', () => {
    const cols = chart(3)
    const e = press(cols, 2, 'ArrowRight')
    expect(e.prevented).toBe(true)
    expect(stops(cols)).toEqual([2])
    expect(cols.some(c => c.focused)).toBe(false)
  })

  test('other keys pass through untouched, Tab included', () => {
    const cols = chart(3)
    for (const key of ['Tab', 'Enter', 'ArrowUp', 'a']) {
      expect(press(cols, 2, key).prevented).toBe(false)
      expect(stops(cols)).toEqual([2])
    }
  })

  test('the markup gives the chart one tab stop, a label per bucket, and a silent tooltip', () => {
    expect(dashboard).toContain('role="list" aria-label="Traffic by {{ hourly ? \'hour\' : \'day\' }}. Use the arrow keys to move between them." @keydown="moveChartFocus"')
    expect(dashboard).toContain('class="relative flex-1 ga-col" role="listitem" tabindex="{{ pt.tabStop ? \'0\' : \'-1\' }}" aria-label="{{ pt.a11yLabel }}"')
    expect(dashboard).toContain('<div aria-hidden="true" class="ga-tip')
    expect(dashboard).toContain('tabStop: i === n - 1,')
  })

  test('a focused bucket shows what a hovered one does, under the app\'s ring', () => {
    expect(dashboardCss).toContain('.ga-col:hover .ga-tip, .ga-col:focus-visible .ga-tip { display: block; }')
    expect(dashboardCss).toContain('.ga-col:hover .ga-dot, .ga-col:focus-visible .ga-dot { opacity: 1; }')
    expect(dashboardCss).toContain('.ga-col:focus-visible { outline: 2px solid var(--focus-ring, var(--accent, currentColor)); outline-offset: -2px; }')
  })
})

describe('date range picker: Escape', () => {
  test('closes the panel and puts focus back on its trigger', () => {
    // eslint-disable-next-line no-new-func
    const pickEscape: (e: unknown) => void = new Function('selStart', 'selHover', `${clientFunction(picker, 'pickEscape')}\nreturn pickEscape`)(
      { set: () => {} },
      { set: () => {} },
    )
    let open = true
    let focused = false
    const details = {
      removeAttribute: (name: string) => { if (name === 'open') open = false },
      querySelector: (sel: string) => sel === 'summary' ? { focus: () => { focused = true } } : null,
    }
    pickEscape({ key: 'Escape', currentTarget: details })
    expect(open).toBe(false)
    expect(focused).toBe(true)

    open = true
    focused = false
    pickEscape({ key: 'Enter', currentTarget: details })
    expect(open).toBe(true)
    expect(focused).toBe(false)
  })
})

describe('Mac traffic chart: a way in without a pointer', () => {
  const mac = readFileSync(join(ROOT, 'resources/native/desktop/Main.stx'), 'utf8')

  test('a standing button pins the latest point, so the readout\'s step buttons appear', () => {
    expect(mac).toContain('accessibilityLabel="Step through the chart" testID="chart-step-in" :if="chartModel().points.length > 0"')
    expect(mac).toContain('@click="pinLatestBucket()"')
    // It sits before the readout, so the next stop after it is the step buttons.
    expect(mac.indexOf('testID="chart-step-in"')).toBeLessThan(mac.indexOf('testID="chart-hover-readout"'))
    // It stays visible while a point is pinned, so pressing it never drops focus.
    expect(mac).not.toMatch(/testID="chart-step-in"[^>]*pinnedBucketIndex\(\) < 0/)
  })

  test('pinLatestBucket pins the last point and does nothing on an empty chart', () => {
    let pinned = -1
    const run = (count: number): number => {
      pinned = -1
      // eslint-disable-next-line no-new-func
      const fn: () => void = new Function('chartModel', 'pinnedBucketIndex', `${clientFunction(mac, 'pinLatestBucket')}\nreturn pinLatestBucket`)(
        () => ({ points: Array.from({ length: count }) }),
        { set: (v: number) => { pinned = v } },
      )
      fn()
      return pinned
    }
    expect(run(7)).toBe(6)
    expect(run(0)).toBe(-1)
  })

  test('the header wraps, so a pinned readout cannot clip the series toggles', () => {
    expect(mac).toContain('<View class="flex-row flex-wrap gap-[8px] items-center justify-between">\n              <View class="flex-row gap-[10px] items-center">\n                <Text class="font-semibold text-[13px]" :style="theme().text" :text="\'Traffic Trend (\' + activeRangeLabel() + \')\'" />')
  })
})

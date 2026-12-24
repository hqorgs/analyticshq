/**
 * Events a site's own server sends: a finished sign-up, a payment, a first use.
 *
 * They used to be answered 204 and thrown away, because a server's HTTP client
 * reads as a script. These run the REAL `/collect` handler against rows held in
 * memory, since what matters is what is stored and what the sender is told.
 */
import type { CollectIo } from '../../app/Analytics/http'
import { describe, expect, test } from 'bun:test'
import { collect } from '../../app/Analytics/http'

type Row = Record<string, unknown>
const SITE = 'site-a'
const KEY = 'the-key-of-site-a'

function store(options: { goals?: Row[], failInsert?: boolean } = {}) {
  const tables: Record<string, Row[]> = { sites: [], sessions: [], page_views: [], custom_events: [], conversions: [] }
  let saltReads = 0
  const io: CollectIo = {
    now: () => new Date('2026-12-24T09:00:00Z'),
    visitorSalt: async () => {
      saltReads++
      return 'salt'
    },
    siteOfKey: async presented => presented === KEY ? SITE : null,
    insert: async (table, values) => {
      if (options.failInsert)
        throw new Error('the database is away')
      tables[table].push({ ...values })
    },
    insertOrIgnore: async (table, values) => {
      if (!tables[table].some(row => row.id === values.id))
        tables[table].push({ ...values })
    },
    query: async sql => /FROM goals/.test(sql) ? options.goals ?? [] : [],
  }
  return { io, tables, saltReads: () => saltReads }
}

const SERVER = 'Bun/1.4.4'
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'

function send(io: CollectIo, body: Row, headers: Record<string, string> = {}): Promise<Response> {
  return collect({
    jsonBody: { s: SITE, ...body },
    headers: new Headers({ 'user-agent': SERVER, 'authorization': `Bearer ${KEY}`, 'cf-connecting-ip': '203.0.113.9', ...headers }),
  }, io)
}

describe('an event sent with the site\'s own key', () => {
  test('is stored, with no visitor, session or address', async () => {
    const { io, tables, saltReads } = store()
    const response = await send(io, { e: 'Payment settled', u: 'https://example.com/billing?token=x', p: { plan: 'pro' }, environment: 'production' })

    expect(response.status).toBe(204)
    expect(tables.custom_events).toHaveLength(1)
    const { id, properties, ...row } = tables.custom_events[0]
    expect(id).toBeString()
    expect(JSON.parse(String(properties))).toEqual({ plan: 'pro' })
    expect(row).toEqual({
      site_id: SITE,
      session_id: null,
      visitor_id: null,
      name: 'Payment settled',
      path: '/billing',
      environment: 'production',
      timestamp: '2026-12-24T09:00:00.000Z',
    })
    expect(tables.sessions).toEqual([])
    expect(tables.page_views).toEqual([])
    expect(saltReads()).toBe(0)
    expect(JSON.stringify(tables)).not.toContain('203.0.113.9')
  })

  test('counts towards a goal every time it happens', async () => {
    const { io, tables } = store({ goals: [{ id: 'g1', type: 'event', pattern: 'Payment settled', match_type: 'exact', value: null, default_amount_minor: null, currency: null }] })
    await send(io, { e: 'Payment settled' })
    await send(io, { e: 'Payment settled' })
    await send(io, { e: 'Something else' })

    expect(tables.custom_events).toHaveLength(3)
    expect(tables.conversions).toHaveLength(2)
    expect(tables.conversions.every(row => row.goal_id === 'g1' && row.session_id === null && row.visitor_id === null)).toBe(true)
  })

  test('that cannot be stored is reported, so the sender can try again', async () => {
    const response = await send(store({ failInsert: true }).io, { e: 'Payment settled' })
    expect(response.status).toBe(503)
  })
})

describe('what a server is refused, and told', () => {
  test('a key that is not this site\'s', async () => {
    const { io, tables } = store()
    expect((await send(io, { e: 'Signup' }, { authorization: 'Bearer something-else' })).status).toBe(401)
    expect((await send(io, { s: 'site-b', e: 'Signup' })).status).toBe(401)
    expect(tables.custom_events).toEqual([])
  })

  test('a page view, a Web Vital or no name at all', async () => {
    const { io, tables } = store()
    for (const e of ['pageview', 'vitals', '', '   ', undefined, 7])
      expect({ e, status: (await send(io, { e })).status }).toEqual({ e, status: 400 })
    expect(tables.custom_events).toEqual([])
    expect(tables.page_views).toEqual([])
  })
})

describe('everything sent without a key', () => {
  test('a script is still dropped', async () => {
    const { io, tables } = store()
    const response = await collect({ jsonBody: { s: SITE, e: 'Signup' }, headers: new Headers({ 'user-agent': SERVER }) }, io)
    expect(response.status).toBe(204)
    expect(tables.custom_events).toEqual([])
  })

  test('a browser is still counted as a visitor, and once per goal', async () => {
    const { io, tables } = store({ goals: [{ id: 'g1', type: 'event', pattern: 'Signup', match_type: 'exact', value: null, default_amount_minor: null, currency: null }] })
    for (let i = 0; i < 2; i++)
      await collect({ jsonBody: { s: SITE, e: 'Signup', u: 'https://example.com/' }, headers: new Headers({ 'user-agent': BROWSER }) }, io)
    expect(tables.custom_events).toHaveLength(2)
    expect(tables.custom_events[0].visitor_id).toBeString()
    expect(tables.sessions).toHaveLength(1)
    expect(tables.conversions).toHaveLength(1)
  })
})

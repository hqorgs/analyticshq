/**
 * The boundary between a Stacks action and the analytics handlers
 * (app/Actions/Analytics/AnalyticsAction.ts). stacks 0.76.36 types an action's
 * query values and JSON body as `unknown`; the handlers read text query
 * parameters and a JSON object body. The guard checks that instead of casting,
 * and every analytics route goes through it, so it must pass what the router
 * really sends and refuse only what a handler could not read.
 */
import { describe, expect, test } from 'bun:test'
import { isAnalyticsRequest } from '../../app/Actions/Analytics/AnalyticsAction'

describe('isAnalyticsRequest', () => {
  test('passes what the router sends: text values, repeated keys, an object body', () => {
    expect(isAnalyticsRequest({ query: { from: '2026-12-01', to: '2026-12-30' } })).toBe(true)
    expect(isAnalyticsRequest({ query: { filter: ['country:DE', 'device:mobile'] } })).toBe(true)
    expect(isAnalyticsRequest({ query: {}, jsonBody: { s: 'site', p: '/' } })).toBe(true)
  })

  test('passes a request with no query or no body at all', () => {
    expect(isAnalyticsRequest({})).toBe(true)
    expect(isAnalyticsRequest({ query: undefined, jsonBody: null })).toBe(true)
  })

  test('refuses a query value that is not text', () => {
    expect(isAnalyticsRequest({ query: { days: 30 } })).toBe(false)
    expect(isAnalyticsRequest({ query: { filter: ['a', 2] } })).toBe(false)
    expect(isAnalyticsRequest({ query: 'from=x' })).toBe(false)
  })

  test('refuses a JSON body that is not an object', () => {
    expect(isAnalyticsRequest({ query: {}, jsonBody: [{ s: 'site' }] })).toBe(false)
    expect(isAnalyticsRequest({ query: {}, jsonBody: 'text' })).toBe(false)
  })
})

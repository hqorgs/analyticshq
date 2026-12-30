import { Action } from '@stacksjs/actions/runtime'
import { corsPreflight, handleAnalyticsRoute, handleTopDimension } from '../../Analytics/http'

type StringQuery = Record<string, string | string[]>

/**
 * stacks 0.76.36 types an action's query values and JSON body as `unknown`.
 * The router only ever puts a string or a string array in the query, and the
 * analytics handlers read the body as a JSON object, so check both here
 * instead of assuming them.
 */
export function isAnalyticsRequest<R extends { query?: unknown, jsonBody?: unknown }>(request: R): request is R & { query?: StringQuery, jsonBody?: Record<string, unknown> | null } {
  const { query, jsonBody } = request
  if (query != null && typeof query !== 'object')
    return false
  const textQuery = query == null || Object.values(query).every(value => typeof value === 'string' || (Array.isArray(value) && value.every(item => typeof item === 'string')))
  const objectBody = jsonBody == null || (typeof jsonBody === 'object' && !Array.isArray(jsonBody))
  return textQuery && objectBody
}

const badRequest = () => Response.json({ error: 'Send text query parameters and a JSON object body.' }, { status: 400 })

export function analyticsCorsAction() {
  return new Action({
    name: 'Analytics CORS Preflight',
    // The route.options registration supplies the HTTP method.
    apiResponse: false,
    handle: () => corsPreflight(),
  })
}

export function analyticsAction(key: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE') {
  return new Action({
    name: `Analytics ${key}`,
    method,
    apiResponse: false,
    handle: request => isAnalyticsRequest(request) ? handleAnalyticsRoute(key, request) : badRequest(),
  })
}

export function topDimensionAction(column: string, key: string, opts: { floorRows?: boolean } = {}) {
  return new Action({
    name: `Analytics Dimension ${key}`,
    method: 'GET',
    apiResponse: false,
    handle: request => isAnalyticsRequest(request) ? handleTopDimension(request, column, key, opts) : badRequest(),
  })
}

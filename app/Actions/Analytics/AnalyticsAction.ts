import { Action } from '@stacksjs/actions/runtime'
import { corsPreflight, handleAnalyticsRoute, handleTopDimension } from '../../Analytics/http'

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
    handle: request => handleAnalyticsRoute(key, request),
  })
}

export function topDimensionAction(column: string, key: string, opts: { floorRows?: boolean } = {}) {
  return new Action({
    name: `Analytics Dimension ${key}`,
    method: 'GET',
    apiResponse: false,
    handle: request => handleTopDimension(request, column, key, opts),
  })
}

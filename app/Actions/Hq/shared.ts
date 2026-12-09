import type { HqRequest } from '@stacksjs/hq/service'

export interface RouterRequest {
  url: string
  method?: string
  headers: Headers
  params?: Record<string, string | undefined>
  jsonBody?: Record<string, unknown> | null
  _authenticatedUser?: unknown
}

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
  })
}

export function toHqRequest(request: RouterRequest): HqRequest {
  return {
    url: String(request.url),
    method: request.method,
    headers: request.headers,
    params: request.params,
    json: async () => request.jsonBody ?? {},
  }
}

export function userIdOf(request: RouterRequest): number | null {
  const user = request._authenticatedUser
  if (typeof user !== 'object' || user === null || !('id' in user))
    return null
  const id = Number((user as { id: unknown }).id)
  return Number.isFinite(id) ? id : null
}

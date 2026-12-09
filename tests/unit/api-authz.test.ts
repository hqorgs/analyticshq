/**
 * API authorization guardrail (issue #3).
 *
 * Site ids are public (they ride in the tracking snippet), so every site-scoped
 * read endpoint MUST be owner-gated — otherwise anyone could read any site's
 * stats. This asserts against the real route source so the gate can't be removed
 * without a red test.
 */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const analytics = readFileSync(join(import.meta.dir, '../../app/Analytics/http.ts'), 'utf8')
const routeTable = readFileSync(join(import.meta.dir, '../../routes/analytics.ts'), 'utf8')

function routeDecl(verbAndPath: string): string {
  const line = routeTable.split('\n').find(l => l.includes(verbAndPath))
  return line ?? ''
}

/** Isolate a single `route.<verb>('<path>', ...)` block up to the next route. */
function routeBlock(path: string): string {
  const start = analytics.indexOf(`'${path}'`)
  if (start === -1)
    return ''
  const rest = analytics.slice(start)
  const end = rest.indexOf('\nhandlers.')
  return end === -1 ? rest : rest.slice(0, end)
}

/**
 * The four reads a machine key may reach (#67), and nothing else.
 *
 * These are gated by `requireSiteRead`, which takes a read key issued for the
 * site OR falls back to the same viewer check as everything below. They drop
 * `.middleware('auth')` because it 401s before the handler and would refuse a
 * key before it could be read — the real check is in the gate, which is
 * asserted separately.
 */
const KEY_READABLE = [
  '/api/sites/{siteId}/stats',
  '/api/sites/{siteId}/timeseries',
  '/api/sites/{siteId}/pages',
  '/api/sites/{siteId}/referrers',
]

const READ_ENDPOINTS = [
  '/api/sites/{siteId}/events',
  '/api/sites/{siteId}/entry-pages',
  '/api/sites/{siteId}/exit-pages',
  '/api/sites/{siteId}/realtime',
  '/api/sites/{siteId}/live',
]

// The page_views breakdowns are registered through one shared helper.
const TOP_DIMENSIONS = [
  '/api/sites/{siteId}/countries',
  '/api/sites/{siteId}/devices',
  '/api/sites/{siteId}/browsers',
  '/api/sites/{siteId}/operating-systems',
  '/api/sites/{siteId}/utm/sources',
  '/api/sites/{siteId}/utm/mediums',
  '/api/sites/{siteId}/utm/campaigns',
]

describe('guardrail: a read key reaches exactly the reads it was issued for', () => {
  // The point of a site key is that it is narrower than a person. If it could
  // reach every /api/sites/{siteId}/* route, it would be a worse version of the
  // user token it replaces, so the set it reaches is pinned here rather than
  // left to whoever edits a route next.
  for (const path of KEY_READABLE) {
    test(`GET ${path} is gated by requireSiteRead`, () => {
      const block = routeBlock(path)
      expect(block).not.toBe('')
      expect(block).toContain('requireSiteRead(request, siteId)')
    })
  }

  test('no other route is gated by requireSiteRead', () => {
    const gated = analytics.split('requireSiteRead(request, siteId)').length - 1
    // One call per allowlisted route, plus the definition's own signature line
    // does not match this call shape.
    expect(gated).toBe(KEY_READABLE.length)
  })

  test('requireSiteRead still enforces viewer for a person', () => {
    // Without this the four routes above would have no role check at all for a
    // signed-in caller: dropping .middleware('auth') on them is only safe
    // because the fallback is the same gate the rest of the file uses.
    const i = analytics.indexOf('async function requireSiteRead(')
    expect(i).toBeGreaterThan(-1)
    const end = analytics.indexOf('\nasync function requireSiteRole(', i)
    expect(end).toBeGreaterThan(i)
    const body = analytics.slice(i, end)
    expect(body).toContain('requireSiteRole(request, siteId, \'viewer\')')
    // And it only accepts a live site token carrying the read scope: anything
    // else falls through to the person check rather than being trusted.
    expect(body).toContain('siteForToken(presented, SITE_SCOPES.read)')
    // A key for another site is refused, not honoured for this one.
    expect(body).toContain('key.siteId !== String(siteId)')
  })
})

describe('guardrail: site-scoped read endpoints require at least viewer', () => {
  // These were owner-gated until #19, which is why an invited colleague could not
  // read a single report. The requirement is now a RANK, and the rank has to be
  // named at the endpoint: `viewer` reads, `admin` also writes, `owner` alone
  // destroys. A read that asks for more than viewer silently un-shares the site.
  for (const path of READ_ENDPOINTS) {
    test(`GET ${path} enforces auth + at least viewer`, () => {
      const block = routeBlock(path)
      expect(block).not.toBe('')
      expect(block).toContain('requireSiteRole(request, siteId, \'viewer\')')
      expect(routeDecl(`route.get('${path}'`)).toContain('.middleware(\'auth\')')
    })
  }
})

describe('guardrail: top-dimension reports are owner-gated', () => {
  test('the topDimension helper enforces auth + site ownership', () => {
    const i = analytics.indexOf('export async function handleTopDimension(')
    expect(i).toBeGreaterThan(-1)

    const end = analytics.indexOf('\nhandlers.', i)
    expect(end).toBeGreaterThan(i)

    const block = analytics.slice(i, end)
    expect(block).toContain('requireSiteRole(request, siteId, \'viewer\')')
  })

  for (const path of TOP_DIMENSIONS) {
    test(`${path} is registered through the gated helper`, () => {
      const line = routeDecl(`route.get('${path}'`)
      expect(line).toContain('topDimensionAction(')
      expect(line).toContain('.middleware(\'auth\')')
    })
  }
})

// Erasure endpoints delete data, so they must be at least as gated as reads.
const DELETE_DECLS = [
  'handlers.delete(\'/api/sites/{siteId}/data\'',
  'handlers.delete(\'/api/sites/{siteId}/visitors/{visitorId}\'',
]

// Site management (rename/edit + cascade delete) mutates owner data too.
const MGMT_DECLS = [
  'handlers.patch(\'/api/sites/{siteId}\'',
  'handlers.delete(\'/api/sites/{siteId}\'',
]

function declBlock(decl: string): string {
  const i = analytics.indexOf(decl)
  expect(i).toBeGreaterThan(-1)
  const rest = analytics.slice(i)
  const end = rest.indexOf('\nhandlers.')
  return end === -1 ? rest : rest.slice(0, end)
}

describe('guardrail: destroying data stays owner-only', () => {
  // An admin is someone trusted with reports and settings. Erasing a client's
  // history, or deleting the site outright, is not the same trust — and it is not
  // recoverable, so the rank here must never be relaxed to admin for convenience.
  for (const decl of DELETE_DECLS.concat(['handlers.delete(\'/api/sites/{siteId}\''])) {
    test(`${decl.slice(9)} enforces auth + owner`, () => {
      const block = declBlock(decl)
      expect(block).toContain('requireSiteOwner(request, siteId)')
      expect(routeDecl(decl.replace(/^handlers\./, 'route.'))).toContain('.middleware(\'auth\')')
    })
  }
})

describe('guardrail: settings and sharing require admin', () => {
  // Writes a viewer must not be able to make. Sharing is here rather than with the
  // reads because a share link hands the data to anyone holding the URL.
  const ADMIN_DECLS = [
    'handlers.patch(\'/api/sites/{siteId}\'',
    'handlers.post(\'/api/sites/{siteId}/goals\'',
    'handlers.post(\'/api/sites/{siteId}/share\'',
    'handlers.delete(\'/api/sites/{siteId}/share\'',
    'handlers.post(\'/api/sites/{siteId}/members\'',
    'handlers.delete(\'/api/sites/{siteId}/members/{userId}\'',
  ]
  for (const decl of ADMIN_DECLS) {
    test(`${decl.slice(9)} enforces auth + admin`, () => {
      const block = declBlock(decl)
      expect(block).toContain('requireSiteRole(request, siteId, \'admin\')')
      expect(routeDecl(decl.replace(/^handlers\./, 'route.'))).toContain('.middleware(\'auth\')')
    })
  }
})

describe('guardrail: no site-scoped endpoint is left ungated', () => {
  const decls = [...analytics.matchAll(/^handlers\.(get|post|patch|put|delete)\('(\/api\/sites\/\{siteId\}[^']*)'/gm)]

  test('there are site-scoped routes to check, so this cannot pass vacuously', () => {
    expect(decls.length).toBeGreaterThan(15)
  })

  for (const m of decls) {
    const [decl, verb, path] = [m[0], m[1], m[2]]
    test(`${verb.toUpperCase()} ${path} resolves a role`, () => {
      const i = analytics.indexOf(decl)
      const rest = analytics.slice(i)
      const end = rest.indexOf('\nhandlers.')
      const block = end === -1 ? rest : rest.slice(0, end)
      // requireSiteRead counts: it takes a read key issued for this site, and
      // otherwise defers to requireSiteRole(..., 'viewer') — asserted above, so
      // accepting it here does not widen what "gated" means. The set of routes
      // allowed to use it is pinned above too.
      expect(block).toMatch(/requireSiteRole\(request, siteId, '(viewer|admin|owner)'\)|requireSiteOwner\(request, siteId\)|requireSiteRead\(request, siteId\)/)
    })
  }
})

/**
 * No model may generate its own REST API (#49).
 *
 * Every test above reads `app/Analytics/http.ts` and asserts a guard is PRESENT.
 * None of them can see whether it RUNS — and for one endpoint, it did not.
 *
 * `useApi` on a model makes the ORM generate CRUD at `/api/{uri}` from
 * `storage/framework/orm/routes.ts`. Site declared it with the same five paths
 * this file guards by hand, and the generated `PATCH /api/sites/{id}` took
 * precedence: site updates were broken outright for everyone, including the
 * owner, answering 400 "Invalid ID parameter" because the generated handler
 * coerces the id to a number and site ids here are strings. The guard in
 * `app/Analytics/http.ts` was correct, asserted by the tests above, and never
 * executed.
 *
 * The generated routes also apply no row scoping unless the model declares
 * `ownership` or carries a `team_id`, and reads are public unless the model opts
 * into middleware. `User` declared `useApi`, so `GET /api/users` returned every
 * name and email address in the database to an unauthenticated request.
 *
 * So this is not a style rule. A model quietly re-adding `useApi` can both
 * expose an unguarded surface and disable a guarded one, and nothing else in
 * this suite would notice. Routes belong in `routes/`, where the guard sits next
 * to the handler and the tests above can see it.
 */
describe('models do not generate routes', () => {
  const modelsDir = join(import.meta.dir, '../../app/Models')
  const models = readdirSync(modelsDir).filter(f => f.endsWith('.ts'))

  test('there are models to check, so this cannot pass vacuously', () => {
    expect(models.length).toBeGreaterThan(4)
  })

  for (const file of models) {
    test(`${file} declares no useApi`, () => {
      // Comments stripped: these models explain at length why they do NOT carry
      // the trait, and matching the explanation would fail a correct file.
      const code = readFileSync(join(modelsDir, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      expect({ file, useApi: /\buseApi\b/.test(code) }).toEqual({ file, useApi: false })
    })
  }
})

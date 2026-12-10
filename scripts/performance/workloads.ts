import assert from 'node:assert/strict'
import type { Workload } from './run'

export async function workloads(root: string): Promise<Workload[]> {
  const { collectFilters, buildFilterSql } = await import(`${root}/app/Analytics/filters.ts`)
  const inputs = Array.from({ length: 250 }, (_, n) => ({ country: 'US', path__contains: `/articles/${n}`, browser: 'Chrome' }))
  const run = () => inputs.map(input => buildFilterSql(collectFilters(input)))
  return [{ name: 'compile 250 dashboard filters', run, verify: () => {
    const results = run()
    assert.equal(results.length, 250)
    assert.equal(results[0].params.length, 3)
    assert.ok(results[0].sql.includes('country'))
  } }]
}

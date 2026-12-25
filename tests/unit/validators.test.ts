import { describe, expect, test } from 'bun:test'
import { defineValidator } from '@stacksjs/validation'
import { validateActionPayload } from '@stacksjs/router/action-validation'
import { isAssignableRole } from '../../app/Analytics/access'
import { looksLikeEmail, normalizeEmail } from '../../app/Analytics/invites'
import { checkInput } from '../../app/Support/action-input'

// Through the router's own resolver, so these prove app/Validators is found by
// name, not only that the functions inside it work.
async function check(validations: Record<string, unknown>, data: Record<string, unknown>) {
  return validateActionPayload(data, validations as never)
}

const ADDRESSES: unknown[] = ['a@b.co', ' Person@Example.COM ', 'first.last+tag@sub.example.com', 'nope', 'a@b', '@b.co', 'a b@c.co', '', '   ', null, undefined, 42, `${'a'.repeat(250)}@example.com`]

describe('InviteEmail', () => {
  test('trims and lowercases a plausible address', async () => {
    const result = await check({ email: 'InviteEmail' }, { email: '  Person@Example.COM ' })
    expect(result.valid).toBe(true)
    expect(result.validated.email).toBe('person@example.com')
  })

  test('refuses an implausible, blank, overlong or omitted address with the old message', async () => {
    for (const data of [{ email: 'nope' }, { email: '' }, { email: `${'a'.repeat(250)}@example.com` }, {}])
      expect((await check({ email: 'InviteEmail' }, data)).errors.email).toEqual(['A valid email address is required'])
  })

  test('agrees with looksLikeEmail on every address', async () => {
    for (const email of ADDRESSES) {
      const result = await check({ email: 'InviteEmail' }, { email })
      expect(`${String(email)} ${result.valid}`).toBe(`${String(email)} ${looksLikeEmail(normalizeEmail(email))}`)
    }
  })
})

describe('AssignableRole', () => {
  test('accepts viewer and admin unchanged', async () => {
    for (const role of ['viewer', 'admin']) {
      const result = await check({ role: 'AssignableRole' }, { role })
      expect(result.valid).toBe(true)
      expect(result.validated.role).toBe(role)
    }
  })

  test('refuses owner, other case, other types and an omitted role', async () => {
    for (const data of [{ role: 'owner' }, { role: 'Admin' }, { role: ['viewer'] }, { role: '' }, {}])
      expect((await check({ role: 'AssignableRole' }, data)).errors.role).toEqual(['role must be one of viewer, admin'])
  })

  test('agrees with isAssignableRole', async () => {
    for (const role of ['viewer', 'admin', 'owner', 'Admin', ' viewer', '', null, 1])
      expect((await check({ role: 'AssignableRole' }, { role })).valid).toBe(isAssignableRole(role))
  })
})

describe('checkInput', () => {
  test('reports email before role, as the invite route always has', async () => {
    expect(await checkInput({ email: 'nope', role: 'owner' }, { email: 'InviteEmail', role: 'AssignableRole' }))
      .toEqual({ ok: false, field: 'email', message: 'A valid email address is required' })
    expect(await checkInput({ email: 'a@b.co', role: 'owner' }, { email: 'InviteEmail', role: 'AssignableRole' }))
      .toEqual({ ok: false, field: 'role', message: 'role must be one of viewer, admin' })
  })

  test('hands back the transformed values', async () => {
    expect(await checkInput({ email: ' A@B.co ', role: 'viewer' }, { email: 'InviteEmail', role: 'AssignableRole' }))
      .toEqual({ ok: true, value: { email: 'a@b.co', role: 'viewer' } })
  })

  test('a validator that throws propagates, so the route answers 500 rather than 400', async () => {
    const broken = defineValidator({ name: 'Broken', validate: () => { throw new Error('database unavailable') } })
    await expect(checkInput({ x: 'y' }, { x: { validator: broken } } as never)).rejects.toThrow('database unavailable')
  })
})

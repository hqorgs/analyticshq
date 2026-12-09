// Signup spam reached a sibling app: names like "Rekor 70.000 TL bonus!
// https://bit.ly/..." registered against victims' addresses, so the welcome
// email delivered the link. These pin the layers that stop it here: the app's
// own name check, and the wiring that puts it and the framework honeypot ahead
// of the framework's RegisterAction.
import { describe, expect, it } from 'bun:test'
import { HttpError } from '@stacksjs/error-handling'
import signupGuard from '../../app/Middleware/SignupGuard'
import { nameContainsLink } from '@stacksjs/forms/spam'
import { LINK_IN_NAME_MESSAGE } from '../../app/Middleware/SignupGuard'
import { createHoneypot } from '../../resources/data/honeypot'

const spamNames = [
  '💰Rekor 70.000 TL bonus! Ucretsiz hesabini ac ve parayi aninda katla! https://bit.ly/4gqgm1l 💰',
  'Free bonus at www.example-casino.ru',
  'claim example.ru/bonus',
]
const realNames = ['Ada Lovelace', 'J.R.R. Tolkien', 'Mary-Jane O\'Neil', 'Zoë Saldaña', 'Glenn Michael Torregosa']

describe('signup spam', () => {
  it('spots a link in a name and leaves real names alone', () => {
    for (const name of spamNames) expect(nameContainsLink(name)).toBe(true)
    for (const name of realNames) expect(nameContainsLink(name)).toBe(false)
  })

  it('reports the trap value and how long the form was open', () => {
    let clock = 1_000
    const honeypot = createHoneypot(() => clock)
    clock = 4_500
    expect(honeypot.fields()).toEqual({ _hp: '', _renderedMs: 3_500 })
    honeypot.set('http://spam.example')
    expect(honeypot.fields()._hp).toBe('http://spam.example')
  })

  it('guards POST /register and registers the middleware aliases', async () => {
    expect(await Bun.file('routes/auth.ts').text()).toContain('route.post(\'/register\', \'Actions/Auth/RegisterAction\').middleware(\'honeypot:strict\').middleware(\'signup-guard\')')
    const aliases = await Bun.file('app/Middleware.ts').text()
    expect(aliases).toContain('\'honeypot\': \'Honeypot\'')
    expect(aliases).toContain('\'signup-guard\': \'SignupGuard\'')
  })

  // Registering is the framework's own action, so the check cannot sit inside
  // it. As route middleware it throws before the action is reached: nothing is
  // written and no welcome email goes out.
  it('refuses a link in the name before the framework registers anyone', async () => {
    expect(await Bun.file('app/Actions/Auth/RegisterAction.ts').exists()).toBe(false)
    const asked = (name: unknown) => ({ get: (key: string) => key === 'name' ? name : undefined }) as unknown as Parameters<typeof signupGuard.handle>[0]

    for (const name of spamNames) {
      let refused: unknown
      try {
        await signupGuard.handle(asked(name))
      }
      catch (error) {
        refused = error
      }
      expect(refused).toBeInstanceOf(HttpError)
      expect((refused as HttpError).status).toBe(422)
      expect((refused as HttpError).message).toBe(LINK_IN_NAME_MESSAGE)
    }
    for (const name of [...realNames, undefined, null, 42])
      expect(await signupGuard.handle(asked(name))).toBeUndefined()
  })

  it('sends the trap and timing fields from the signup page', async () => {
    const page = await Bun.file('resources/views/register.stx').text()
    expect(page).toContain('...honeypot.fields()')
    expect(page).toContain('@input="honeypot.set($event.target.value)"')
    expect(page).not.toContain('storage/framework/defaults')
  })
})

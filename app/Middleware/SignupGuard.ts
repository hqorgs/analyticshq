import { HttpError } from '@stacksjs/error-handling'
import { nameContainsLink } from '@stacksjs/forms/spam'
import { Middleware } from '@stacksjs/router'

export const LINK_IN_NAME_MESSAGE = 'A name can’t contain a link. Please enter just your name.'

/**
 * Refuses a signup whose name carries a link, before the framework's
 * RegisterAction runs, so nothing is written and no welcome email goes out.
 *
 * POST /register is the framework's own action (routes/auth.ts). This check
 * used to be the one line that made the app keep a copy of that action; as
 * route middleware it runs ahead of the original instead.
 * The check is the framework's `nameContainsLink` (`@stacksjs/forms/spam`);
 * tests/unit/signup-spam.test.ts names the spam it stops.
 *
 * Usage: route.post('/register', 'Actions/Auth/RegisterAction').middleware('signup-guard')
 */
export default new Middleware({
  name: 'signup-guard',
  priority: 2,

  handle(request) {
    const req = request as unknown as { get?: (key: string) => unknown }
    const name = typeof req.get === 'function' ? req.get('name') : undefined
    if (nameContainsLink(name))
      throw new HttpError(422, LINK_IN_NAME_MESSAGE)
  },
})

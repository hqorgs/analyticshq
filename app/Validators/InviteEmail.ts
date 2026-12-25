import { defineValidator } from '@stacksjs/validation'
import { looksLikeEmail, normalizeEmail } from '../Analytics/invites'

/**
 * The address a site invitation goes to: trimmed, lowercased, and plausible.
 * Deliberately permissive, as looksLikeEmail is: delivery is the real test.
 */
export default defineValidator<string>({
  name: 'InviteEmail',
  message: 'A valid email address is required',
  runWhenEmpty: true,
  transform: value => normalizeEmail(value),
  validate: email => looksLikeEmail(email) || 'A valid email address is required',
})

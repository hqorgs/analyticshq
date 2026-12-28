import { defineValidator } from '@stacksjs/validation'

const MESSAGE = 'must be true or false'

/**
 * One of a person's email switches for a site (#47): digest or alerts. Left
 * out means "unchanged", so an empty value passes and only a present one is
 * checked.
 */
export default defineValidator<boolean>({
  name: 'NotificationSwitch',
  message: MESSAGE,
  validate: value => typeof value === 'boolean' || MESSAGE,
})

import { defineValidator } from '@stacksjs/validation'
import { ASSIGNABLE_ROLES, isAssignableRole } from '../Analytics/access'

const MESSAGE = `role must be one of ${ASSIGNABLE_ROLES.join(', ')}`

/** A role a site admin can hand out. Owner is never assignable; case counts. */
export default defineValidator({
  name: 'AssignableRole',
  message: MESSAGE,
  runWhenEmpty: true,
  validate: value => isAssignableRole(value) || MESSAGE,
})

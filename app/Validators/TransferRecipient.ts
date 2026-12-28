import { defineValidator } from '@stacksjs/validation'

const MESSAGE = 'user_id must be the id of an admin on this site'

/**
 * Who a site is being handed to (#48): a positive whole user id. Whether that
 * person is an admin on the site is checked against the database by
 * app/Analytics/ownership.ts, which is the only place that can know.
 */
export default defineValidator<number>({
  name: 'TransferRecipient',
  message: MESSAGE,
  runWhenEmpty: true,
  transform: (value: unknown) => {
    const text = typeof value === 'string' ? value.trim() : ''
    return (/^\d+$/.test(text) ? Number(text) : value) as number
  },
  validate: value => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) || MESSAGE,
})

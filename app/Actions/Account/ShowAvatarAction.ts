import type { RequestInstance } from '@stacksjs/types'
import { Action } from '@stacksjs/actions'
import { readAvatar } from '../../Support/avatars'

/**
 * Serve an uploaded profile photo. For now only its owner can load it: the
 * only places a photo is drawn are the viewer's own top bar and account page.
 * Anyone else gets the same 404 as a user with no photo, so the route does not
 * reveal who has uploaded one.
 *
 * The bytes were sniffed as PNG, JPEG or WebP on the way in, and go out with
 * nosniff and a CSP that allows nothing, so a browser can only ever treat them
 * as the image type stored. The URL carries `?v=<updated_at>`, so it can be
 * cached hard: a new upload changes the URL.
 */
export default new Action({
  name: 'ShowAvatarAction',
  description: 'Serve a profile photo to its owner',
  method: 'GET',
  apiResponse: false,

  async handle(request: RequestInstance) {
    const notFound = new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } })
    const user = await request.user()
    const userId = String((request as unknown as { params?: Record<string, unknown> }).params?.userId ?? '')
    if (!user || !/^\d+$/.test(userId) || Number(userId) !== Number(user.id))
      return notFound
    const avatar = await readAvatar(Number(userId))
    if (!avatar)
      return notFound
    return new Response(avatar.data, {
      status: 200,
      headers: {
        'Content-Type': avatar.mime,
        'Content-Length': String(avatar.data.byteLength),
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Last-Modified': avatar.updatedAt.toUTCString(),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'default-src \'none\'; sandbox',
      },
    })
  },
})

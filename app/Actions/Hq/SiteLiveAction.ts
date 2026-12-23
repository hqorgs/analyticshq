import type { RouterRequest } from './shared'
import { Action } from '@stacksjs/actions/runtime'
import { handleSiteLiveStreamRequest } from '../../Hq/summary'

export default new Action({
  name: 'SiteLiveAction',
  description: 'Read-key live visitor stream of one site for the HQ dashboard',
  method: 'GET',
  apiResponse: false,

  async handle(request) {
    const req = request as unknown as RouterRequest
    return handleSiteLiveStreamRequest(req, String(req.params?.siteId ?? ''))
  },
})

import type { RouterRequest } from './shared'
import { Action } from '@stacksjs/actions/runtime'
import { hq } from '../../Hq/service'
import { toHqRequest } from './shared'

export default new Action({
  name: 'PollConnectAction',
  description: 'Poll an HQ CLI connect code for pending or approved grant',
  method: 'GET',
  apiResponse: false,

  async handle(request) {
    const req = request as unknown as RouterRequest
    return hq.pollConnect(toHqRequest(req), String(req.params?.code ?? ''))
  },
})

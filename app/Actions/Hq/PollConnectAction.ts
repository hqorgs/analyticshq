import type { HqRequest } from '@stacksjs/hq/service'
import { Action } from '@stacksjs/actions/runtime'
import { hq } from '../../Hq/service'

export default new Action({
  name: 'PollConnectAction',
  description: 'Poll an HQ CLI connect code for pending or approved grant',
  method: 'GET',
  apiResponse: false,

  async handle(request) {
    return hq.pollConnect(request as unknown as HqRequest)
  },
})

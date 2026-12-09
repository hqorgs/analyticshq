import type { RouterRequest } from './shared'
import { Action } from '@stacksjs/actions/runtime'
import { hq } from '../../Hq/service'
import { toHqRequest } from './shared'

export default new Action({
  name: 'UsageAction',
  description: 'Report plan meter usage for a read-key principal',
  method: 'GET',
  apiResponse: false,

  async handle(request) {
    return hq.usage(toHqRequest(request as unknown as RouterRequest))
  },
})

import type { RouterRequest } from './shared'
import { Action } from '@stacksjs/actions/runtime'
import { confirmationCode } from '@stacksjs/hq/service'
import { hq } from '../../Hq/service'
import { json, toHqRequest } from './shared'

export default new Action({
  name: 'StartConnectAction',
  description: 'Issue an HQ CLI connect code and confirmation code',
  method: 'POST',
  apiResponse: false,

  async handle(request) {
    const started = await hq.startConnect(toHqRequest(request as unknown as RouterRequest))
    if (started.status !== 201)
      return started
    const body = await started.json() as { code: string, approveUrl: string, confirmCode?: string }
    return json({ ...body, confirmCode: body.confirmCode ?? await confirmationCode(body.code) }, 201)
  },
})

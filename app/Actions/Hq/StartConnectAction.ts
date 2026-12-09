import type { HqRequest } from '@stacksjs/hq/service'
import { Action } from '@stacksjs/actions/runtime'
import { confirmationCode } from '@stacksjs/hq/service'
import { hq } from '../../Hq/service'
import { json } from './shared'

export default new Action({
  name: 'StartConnectAction',
  description: 'Issue an HQ CLI connect code and confirmation code',
  method: 'POST',
  apiResponse: false,

  async handle(request) {
    const started = await hq.startConnect(request as unknown as HqRequest)
    if (started.status !== 201)
      return started
    const body = await started.json() as { code: string, approveUrl: string, confirmCode?: string }
    return json({ ...body, confirmCode: body.confirmCode ?? await confirmationCode(body.code) }, 201)
  },
})

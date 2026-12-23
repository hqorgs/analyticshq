import { Action } from '@stacksjs/actions/runtime'
import { fetchFaviconResponse } from '../Support/favicon'

export default new Action({
  name: 'FaviconAction',
  description: 'Proxy a site favicon for the dashboard',
  method: 'GET',
  apiResponse: false,

  async handle(request) {
    const url = new URL((request as unknown as Request).url)
    const format = url.searchParams.get('format') === 'raster' ? 'raster' : 'auto'
    return fetchFaviconResponse(url.searchParams.get('domain'), format)
  },
})

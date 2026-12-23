import { route } from '@stacksjs/router'

/**
 * HQ connect and usage endpoints (`@stacksjs/hq/service`), mounted at root.
 */
route.post('/api/cli/connect', 'Actions/Hq/StartConnectAction').skipCsrf().rateLimit(10, 'minute')
route.get('/api/cli/connect/{code}', 'Actions/Hq/PollConnectAction').rateLimit(120, 'minute')
route.get('/api/v1/usage', 'Actions/Hq/UsageAction')
route.get('/api/v1/sites/{siteId}/summary', 'Actions/Hq/SiteSummaryAction')
route.get('/api/v1/sites/{siteId}/live', 'Actions/Hq/SiteLiveAction')
route.post('/api/cli/connect/{code}/approve', 'Actions/Hq/ApproveConnectAction').middleware('auth').skipCsrf()

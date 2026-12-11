import { createNativeDesktopAgentHandler } from './local-discovery'

export default createNativeDesktopAgentHandler({
  service: 'analyticshq',
  defaultUrl: 'https://analyticshq.org',
  defaultName: 'AnalyticsHQ',
  urlKeys: ['ANALYTICSHQ_URL', 'ANALYTICSHQ_HOST'],
  readKeyKeys: ['ANALYTICSHQ_READ_KEY'],
  projectKeys: ['ANALYTICSHQ_SITE_ID', 'ANALYTICSHQ_APP_ID'],
  requireProject: true,
})

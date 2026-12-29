import { withSessionRetry } from "./packages/shared/sessionFetch"
import { sentryFetchOptions, recordFetchFailure, fetchFailureTags, prepareNextAuthFetchEvent } from "./packages/shared/fetchFailure"
import { isObscuraRejection, prepareSentryEvent } from './packages/shared/sentryEvent'
import * as Sentry from '@sentry/nextjs'
import constants from './packages/shared/constants.json'

const environment = process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || process.env.NODE_ENV
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN
  ?? (environment === 'production' ? constants.sentry.dsn : undefined)

const client = Sentry.init({
  dsn,
  ...sentryFetchOptions,
  enabled: Boolean(dsn),
  environment,
  dataCollection: {
    userInfo: false, cookies: false, httpHeaders: false, httpBodies: [],
    urlQueryParams: false, stackFrameVariables: false, databaseQueryData: false,
    genAI: { inputs: false, outputs: false }, queues: false,
  },
  maxBreadcrumbs: 0,
  beforeSend(event, hint) {
    if (isObscuraRejection(event)) return null
    const tags = fetchFailureTags(hint.originalException)
    if (tags) event.tags = { ...event.tags, ...tags }
    return prepareSentryEvent(event)
  },
  integrations: [Sentry.captureConsoleIntegration({ levels: ['error'] })],
  initialScope: { tags: { service: 'website-browser' } },
})

// Read error.name before SDK normalization flattens extra.arguments[3].error.
client?.addEventProcessor(event =>
  prepareNextAuthFetchEvent(event, location.origin, navigator.onLine, document.visibilityState)
)

// Correlate by error identity without storing breadcrumbs or request details.
client?.on('beforeOutgoingRequestBreadcrumb', (crumb, hint) => {
  if (crumb.category === 'fetch' && 'data' in hint) {
    recordFetchFailure(hint.data, crumb.data?.url, location.origin, navigator.onLine, document.visibilityState)
  }
})

window.fetch = withSessionRetry(window.fetch.bind(window), attributes => {
  Sentry.metrics.count('auth.session.response_failure', 1, { attributes })
})

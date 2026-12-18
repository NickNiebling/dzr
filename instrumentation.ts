import { prepareSentryEvent } from './packages/shared/sentryEvent'
import * as Sentry from '@sentry/nextjs'
import constants from './packages/shared/constants.json'

const vmLoaderWarning = /^\(node:\d+\) ExperimentalWarning: vm\.USE_MAIN_CONTEXT_DEFAULT_LOADER is an experimental feature and might change at any time(?:\r?\n|$)/

export function register() {
  const environment = process.env.SENTRY_ENVIRONMENT || process.env.VERCEL_ENV || process.env.NODE_ENV
  const dsn = process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN
    ?? (environment === 'production' ? constants.sentry.dsn : undefined)
  Sentry.init({
    dsn,
    enabled: Boolean(dsn),
    environment,
    dataCollection: {
      userInfo: false, cookies: false, httpHeaders: false, httpBodies: [],
      urlQueryParams: false, stackFrameVariables: false, databaseQueryData: false,
      genAI: { inputs: false, outputs: false }, queues: false,
    },
    maxBreadcrumbs: 0,
    beforeSend(event) {
      // Node writes this experimental warning through console.error.
      if (event.logger === 'console' && event.message && vmLoaderWarning.test(event.message)) return null
      return prepareSentryEvent(event)
    },
    integrations: [Sentry.captureConsoleIntegration({ levels: ['error'] })],
    initialScope: { tags: { service: 'website' } },
  })
}

export const onRequestError = Sentry.captureRequestError

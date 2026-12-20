import { withSentryConfig } from '@sentry/nextjs/config'
import path from 'path'
import { fileURLToPath } from 'url'

/** @type {import('next').NextConfig} */
const projectRoot = path.dirname(fileURLToPath(import.meta.url))
// Roads are opened by world id, so Next cannot see the path. The snapshot has to be traced.
const sauceFiles = ['./data/sauce/**/*']

const nextConfig = {
  // Start OAuth on the callback host so the browser sends its host-only state cookie.
  async redirects() {
    if (!/^https:\/\/www\.dzrracingseries\.com\/?$/.test(process.env.NEXTAUTH_URL || '')) return []
    return [{
      source: '/:path*',
      has: [{ type: 'host', value: 'dzrracingseries\\.com' }],
      destination: 'https://www.dzrracingseries.com/:path*',
      permanent: false,
    }]
  },
  env: {
    // Keep Vercel previews distinct from production in the browser too.
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT
      || process.env.VERCEL_ENV || process.env.NODE_ENV,
  },
  // A package-lock.json in a parent folder would otherwise become the Turbopack root.
  turbopack: {
    root: projectRoot,
  },
  // Next writes an AGENTS.md on dev startup unless this is off.
  agentRules: false,
  outputFileTracingIncludes: {
    '/api/route-profile': sauceFiles,
    '/api/route-profile/route': sauceFiles,
  },
  // `next dev` uses Turbopack and ignores this hook. The dev script passes --webpack so
  // edits under apps/ (the bot and API) do not rebuild the site.
  webpack: (config) => {
    config.watchOptions = {
      ...config.watchOptions,
      ignored: ['**/node_modules/**', '**/apps/**'],
    }
    return config
  },
}

const uploadSourcemaps = process.env.SENTRY_UPLOAD_SOURCEMAPS === 'true'

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  silent: true,
  telemetry: false,
  release: { create: uploadSourcemaps, finalize: uploadSourcemaps },
  // Upload requires a build token with write access, separate from read-only tooling.
  sourcemaps: { disable: !uploadSourcemaps },
})

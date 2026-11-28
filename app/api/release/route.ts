export const dynamic = 'force-dynamic'

export function GET() {
  const headers = { 'Cache-Control': 'no-store' }
  const version = process.env.VERCEL_DEPLOYMENT_ID
  if (process.env.VERCEL_ENV !== 'production' || !version) {
    return new Response(null, { status: 404, headers })
  }

  return Response.json({ service: 'website', version, commit: process.env.VERCEL_GIT_COMMIT_SHA }, { headers })
}

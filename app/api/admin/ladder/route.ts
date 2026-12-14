import * as Sentry from '@sentry/nextjs'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { flaskData } from '@/app/api/admin/_lib/flask'

type SessionUpdate = { session: string; expiresAt: string }
const updateErrors: Partial<Record<number, string>> = {
  400: 'Enter the connect.sid value and a future expiry.',
  409: 'Another admin saved a Ladder session. Reload the page before trying again.',
}

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function timestamp(value: unknown) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

async function ladderSession(update?: SessionUpdate) {
  function unavailable(reason: string, upstreamStatus?: number) {
    // The request, upstream response and fetch errors may contain credentials.
    const operation = update ? 'save' : 'load'
    Sentry.captureMessage(`Ladder session ${operation} failed: ${reason}`, {
      level: 'error',
      tags: {
        feature: 'ladder-session',
        operation,
        ...(upstreamStatus !== undefined && { upstream_status: upstreamStatus }),
      },
    })
    return reply({ error: 'Ladder session management is unavailable. Try again later.' }, 503)
  }

  const key = process.env.LADDER_ADMIN_KEY
  if (!key) return unavailable('missing LADDER_ADMIN_KEY')
  if (!process.env.CONTENT_API_BASE_URL) return unavailable('missing CONTENT_API_BASE_URL')

  try {
    const { status, body } = await flaskData('/ladder/session', {
      method: update ? 'POST' : undefined,
      body: update,
      key,
    })
    const error = update && updateErrors[status]
    if (error) return reply({ error }, status)
    if (status < 200 || status >= 300) return unavailable(`API returned HTTP ${status}`, status)
    if (body?.updatedAt === undefined) return unavailable('missing session metadata', status)

    const updatedAt = timestamp(body?.updatedAt)
    const expiresAt = timestamp(body?.expiresAt)
    if (update && (!updatedAt || !expiresAt)) return unavailable('invalid timestamps', status)
    return reply({ updatedAt, expiresAt, invalidatedAt: timestamp(body?.invalidatedAt) })
  } catch {
    return unavailable('API request failed')
  }
}

async function handle(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  if (req.method !== 'POST') return ladderSession()

  const invalidInput = () => reply({ error: updateErrors[400] }, 400)
  const contentType = req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/json') return invalidInput()
  const body = await req.json().catch(() => null)
  const expiresAt = timestamp(body?.expiresAt)
  if (typeof body?.session !== 'string' || !body.session.trim() ||
      !expiresAt || Date.parse(expiresAt) <= Date.now()) {
    return invalidInput()
  }
  return ladderSession({ session: body.session, expiresAt })
}

export { handle as GET, handle as POST }

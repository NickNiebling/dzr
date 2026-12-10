import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { flaskData } from '@/app/api/admin/_lib/flask'

type SessionUpdate = { session: string; expiresAt: string }
const updateErrors: Partial<Record<number, string>> = {
  400: 'Enter the connect.sid value and a future expiry.',
  409: 'Another admin saved a Ladder session. Reload the page before trying again.',
  422: 'Ladder rejected this session. Copy a fresh connect.sid and try again.',
}

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function timestamp(value: unknown) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

function unavailable() {
  return reply({ error: 'Ladder session management is unavailable. Try again later.' }, 503)
}

async function ladderSession(update?: SessionUpdate) {
  const key = process.env.LADDER_ADMIN_KEY
  if (!key) return unavailable()

  try {
    const { status, body } = await flaskData('/ladder/session', {
      method: update ? 'POST' : undefined,
      body: update,
      key,
    })
    const error = update && updateErrors[status]
    if (error) return reply({ error }, status)
    if (status < 200 || status >= 300 || body?.updatedAt === undefined) return unavailable()

    const updatedAt = timestamp(body?.updatedAt)
    const expiresAt = timestamp(body?.expiresAt)
    if (update && (!updatedAt || !expiresAt)) return unavailable()
    return reply({ updatedAt, expiresAt, invalidatedAt: timestamp(body?.invalidatedAt) })
  } catch {
    return unavailable()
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

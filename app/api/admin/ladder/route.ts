import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { flaskData } from '@/app/api/admin/_lib/flask'

type SessionUpdate = { session: string; expiresAt: string }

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

function invalidInput() {
  return reply({ error: 'Enter the connect.sid value and a future expiry.' }, 400)
}

async function ladderSession(update?: SessionUpdate) {
  const key = process.env.LADDER_ADMIN_KEY
  if (!key) return unavailable()

  try {
    const { status, body } = await flaskData('/ladder/session', {
      method: update ? 'POST' : 'GET',
      body: update,
      auth: { 'X-Ladder-Admin-Key': key },
    })
    if (update && status === 400) return invalidInput()
    if (update && status === 422) {
      return reply({ error: 'Ladder rejected this session. Copy a fresh connect.sid and try again.' }, 422)
    }
    if (update && status === 409) {
      return reply({ error: 'Another admin saved a Ladder session. Reload the page before trying again.' }, 409)
    }
    if (status < 200 || status >= 300 || body?.updatedAt === undefined) return unavailable()

    const updatedAt = timestamp(body?.updatedAt)
    const expiresAt = timestamp(body?.expiresAt)
    if (update && (!updatedAt || !expiresAt)) return unavailable()
    return reply({ updatedAt, expiresAt, invalidatedAt: timestamp(body?.invalidatedAt) })
  } catch {
    return unavailable()
  }
}

export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  return ladderSession()
}

export async function POST(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error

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

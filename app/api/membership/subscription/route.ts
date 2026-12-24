import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { startSubscription, readSubscription, endSubscription } from '@/app/api/membership/subscriptionActions'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

async function callerId(req: Request): Promise<{ userId: string; email: string } | null> {
  const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
  const userId = String((token as any)?.discordId || (token as any)?.sub || '').trim()
  return token && userId ? { userId, email: String((token as any)?.email || '') } : null
}

/** The member's subscription, refreshed from Vipps (this is also the return page's confirmation). */
export async function GET(req: Request) {
  const caller = await callerId(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return readSubscription(caller.userId)
}

/** Start an annual subscription. The first payment covers the chosen option, if any. */
export async function POST(req: Request) {
  const caller = await callerId(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return startSubscription(caller, await req.json().catch(() => null))
}

/** Stop the subscription. Coverage already paid for is kept. */
export async function DELETE(req: Request) {
  const caller = await callerId(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return endSubscription(caller.userId, req)
}

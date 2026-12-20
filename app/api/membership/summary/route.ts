import { refreshMembership } from '@/app/api/membership/coverage'
import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  try {
    const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const userId = (token as any)?.discordId || (token as any)?.sub || null
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    return NextResponse.json(await refreshMembership(String(userId)), { status: 200 })
  } catch (err: any) {
    reportRecurringError('membership.read', 'Membership summary lookup failed')
    return NextResponse.json({ error: err?.message || 'Failed to load summary' }, { status: 500 })
  }
}



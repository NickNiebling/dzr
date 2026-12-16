import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { processRenewal } from '../processRenewal'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(req: Request) {
  try {
    const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
    const callerUserId = String(token?.discordId || token?.sub || '').trim()
    if (!callerUserId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const reference = new URL(req.url).searchParams.get('reference')?.trim()
    if (!reference || !/^[a-zA-Z0-9-]{8,64}$/.test(reference)) {
      return NextResponse.json({ error: 'Invalid reference' }, { status: 400 })
    }
    const result = await processRenewal(reference, { source: 'membership-confirm', callerUserId })
    if (result.status === 'not_found') return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    if (result.status === 'forbidden') return NextResponse.json({ error: 'Payment does not belong to current user' }, { status: 403 })
    return NextResponse.json({ reference, ...result })
  } catch {
    console.error('Vipps membership confirmation failed')
    return NextResponse.json({ error: 'Confirm failed' }, { status: 500 })
  }
}

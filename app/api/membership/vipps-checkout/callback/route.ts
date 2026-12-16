import { NextResponse } from 'next/server'
import { callbackReference } from '../../checkoutCallback'
import { processRenewal } from '../processRenewal'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(req: Request) {
  const reference = await callbackReference(req)
  if (reference) {
    try {
      await processRenewal(reference, { source: 'membership-callback' })
    } catch {
      console.error('Vipps membership callback processing failed')
      return NextResponse.json({ received: false }, { status: 503 })
    }
  }
  // Acknowledge invalid callbacks without processing them or inviting retries.
  return NextResponse.json({ received: true })
}

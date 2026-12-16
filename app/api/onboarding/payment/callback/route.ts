import { NextResponse } from 'next/server'
import { callbackReference } from '@/app/api/membership/checkoutCallback'
import { processOnboardingPayment } from '@/app/api/onboarding/_lib/payment'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(req: Request) {
  const reference = await callbackReference(req)
  if (reference) {
    try {
      await processOnboardingPayment(reference)
    } catch {
      console.error('Vipps onboarding callback processing failed')
      return NextResponse.json({ received: false }, { status: 503 })
    }
  }
  return NextResponse.json({ received: true })
}

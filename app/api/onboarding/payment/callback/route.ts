import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { processOnboardingPayment } from '@/app/api/onboarding/_lib/payment'
import { isVippsCallbackAuthorized } from '@/app/lib/sharedSecret'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(req: Request) {
  try {
    if (!isVippsCallbackAuthorized(req.headers.get('authorization'))) {
      // Always return 200 to avoid Vipps retry storms.
      return NextResponse.json({ received: true }, { status: 200 })
    }

    const body = await req.json().catch(() => ({} as any))
    const reference = String(body?.reference || '').trim()
    if (!reference) return NextResponse.json({ received: true }, { status: 200 })

    await processOnboardingPayment(reference)
    return NextResponse.json({ received: true }, { status: 200 })
  } catch {
    reportRecurringError('onboarding.callback', 'Onboarding payment callback failed')
    return NextResponse.json({ received: true }, { status: 200 })
  }
}

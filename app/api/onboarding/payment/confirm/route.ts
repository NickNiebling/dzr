import { syncSubscription } from '@/app/lib/membershipSubscription'
import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { getOnboardingSessionFromRequest } from '@/app/api/onboarding/_lib/session'
import { completeOnboardingPayment, processOnboardingPayment } from '@/app/api/onboarding/_lib/payment'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(req: Request) {
  try {
    const onboarding = await getOnboardingSessionFromRequest(req)
    if (!onboarding) return NextResponse.json({ error: 'Missing onboarding session' }, { status: 401 })

    const reference = String(new URL(req.url).searchParams.get('reference') || '').trim()
    if (!reference) return NextResponse.json({ error: 'Missing reference' }, { status: 400 })

    if (reference === 'subscription') {
      const userId = onboarding.session.discordId?.trim()
      if (!userId || !onboarding.session.steps.discordLinked) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      const sub = await syncSubscription(userId)
      if (!sub || sub.onboarding?.sessionId !== onboarding.sessionId) {
        return NextResponse.json({ error: 'Tilmeldingen tilhører ikke denne session.' }, { status: 403 })
      }
      // Approval alone does not grant membership. Wait for the first recorded payment.
      const initial = Object.entries(sub.charges).filter(([, charge]) =>
        charge.years.some(year => sub.initialYears?.includes(year)))
      const paid = initial.find(([, charge]) => charge.granted)
      if (paid) {
        return NextResponse.json(await completeOnboardingPayment(
          onboarding.sessionId, `recurring_${paid[0]}`, userId, new Date().toISOString(),
        ))
      }
      const failed = sub.status === 'expired' || sub.status === 'stopped' ||
        initial.some(([, charge]) => charge.status === 'FAILED')
      return NextResponse.json({ status: failed ? 'failed' : 'pending' })
    }
    const result = await processOnboardingPayment(reference, onboarding.sessionId)
    if (result.status === 'forbidden') return NextResponse.json({ error: 'Payment does not belong to onboarding session' }, { status: 403 })
    if (result.status === 'not_found') return NextResponse.json({ error: 'Payment reference not found' }, { status: 404 })

    return NextResponse.json(result, { status: 200 })
  } catch {
    reportRecurringError('onboarding.confirm', 'Onboarding payment confirm failed')
    return NextResponse.json({ error: 'Kunne ikke bekræfte betalingen' }, { status: 500 })
  }
}

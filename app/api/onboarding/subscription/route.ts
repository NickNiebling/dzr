import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { readSubscription, endSubscription } from '@/app/api/membership/subscriptionActions'
import { getOnboardingSessionFromRequest } from '@/app/api/onboarding/_lib/session'
import { completeOnboardingPayment } from '@/app/api/onboarding/_lib/payment'
import { initialPayment } from '@/app/lib/membershipSubscription'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// A returning rider can authenticate again after cookie expiry. Only the linked
// Discord identity selects the agreement, never a URL parameter or request body.
async function caller(req: Request) {
  const onboarding = await getOnboardingSessionFromRequest(req)
  const userId = onboarding?.session.discordId?.trim()
  if (!onboarding?.session.steps?.discordLinked || !userId) return null
  return { ...onboarding, userId }
}

export async function GET(req: Request) {
  const rider = await caller(req)
  if (!rider) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  return readSubscription(rider.userId, async sub => {
    if (sub.onboarding?.sessionId !== rider.sessionId || sub.userId !== rider.userId) return false
    const payment = initialPayment(sub)
    if (!payment?.paidId || !sub.initialYears?.includes(new Date().getUTCFullYear())) return false
    const reference = `recurring_${payment.paidId}`
    if (rider.session.steps.paymentSucceeded && rider.session.paymentReference === reference) return false
    const paid = (await adminDb.collection('payments').doc(reference).get()).data()
    if (paid?.status !== 'succeeded' || paid.userId !== rider.userId ||
        paid.onboardingSessionId !== rider.sessionId || paid.recurring?.agreementId !== sub.agreementId) return false
    const result = await completeOnboardingPayment({
      onboardingSessionId: rider.sessionId, reference, paymentId: reference, userId: rider.userId, paidAt: paid.paidAt,
    })
    return result.status === 'succeeded'
  })
}

export async function DELETE(req: Request) {
  const rider = await caller(req)
  if (!rider) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return endSubscription(rider.userId, req)
}

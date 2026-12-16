import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { verifyCheckout } from '@/app/api/membership/verifyCheckout'
import { syncClubMemberRole, syncMemberRoleOnLogin } from '@/app/utils/discordRoleSync'
import { updateOnboardingSession } from '@/app/api/onboarding/_lib/session'

type ProcessPaymentResult =
  | { status: 'succeeded'; reference: string }
  | { status: 'pending'; reference: string }
  | { status: 'failed'; reference: string }
  | { status: 'forbidden'; reference: string }
  | { status: 'not_found'; reference: string }

export async function processOnboardingPayment(reference: string, expectedSessionId?: string): Promise<ProcessPaymentResult> {
  const cleanReference = String(reference || '').trim()
  if (!cleanReference) return { status: 'not_found', reference: cleanReference }

  const docRef = adminDb.collection('payments').doc(`checkout_${cleanReference}`)
  const local = (await docRef.get()).data()
  if (!local) return { status: 'not_found', reference: cleanReference }
  const onboardingSessionId = String(local?.onboardingSessionId || '').trim()
  if (!onboardingSessionId) return { status: 'forbidden', reference: cleanReference }
  if (expectedSessionId && onboardingSessionId !== expectedSessionId) {
    return { status: 'forbidden', reference: cleanReference }
  }

  const userId = String(local.userId || local.discordId || '').trim()
  const onboardingData = (await adminDb.collection('onboarding_sessions').doc(onboardingSessionId).get()).data()
  if (!userId || !onboardingData || onboardingData.discordId !== userId) {
    return { status: 'forbidden', reference: cleanReference }
  }

  const result = await verifyCheckout(cleanReference, local, true)
  if (result.status !== 'succeeded') return { status: result.status, reference: cleanReference }

  const { session, capturedAmount } = result
  const billingDetails = session?.billingDetails || {}
  const fullName = String(local?.fullName || `${billingDetails.firstName || ''} ${billingDetails.lastName || ''}`.trim() || '').trim()
  const userEmail = String(local?.userEmail || billingDetails?.email || '').trim()
  const coversYears: number[] = Array.isArray(local?.coversYears) ? local.coversYears : [new Date().getUTCFullYear()]
  const coveredThroughYear = typeof local?.coveredThroughYear === 'number' ? local.coveredThroughYear : Math.max(...coversYears)
  const now = new Date().toISOString()
  const paidAt = local.paidAt || now

  await docRef.set({
    userId,
    userEmail,
    fullName,
    checkout: {
      reference: cleanReference,
      sessionState: session.sessionState ?? null,
      paymentState: 'CAPTURED',
      capturedAmount,
      lastOnboardingConfirmAt: now,
      lastSessionInfo: session,
    },
    status: 'succeeded',
    paidAt,
    coveredThroughYear,
    coversYears,
    updatedAt: now,
  }, { merge: true })

  await adminDb.collection('memberships').doc(userId).set({
    userId,
    fullName: fullName || null,
    currentStatus: 'club',
    coveredThroughYear,
    lastPaymentId: `checkout_${cleanReference}`,
    updatedAt: now,
  }, { merge: true })

  const { ensureDefaultCoachProfile } = await import('@/app/lib/ensureCoachProfile')
  await ensureDefaultCoachProfile(userId)

  const roleSync = await syncClubMemberRole({
    userId,
    coveredThroughYear,
    source: 'onboarding-payment',
  })
  const memberRoleSync = await syncMemberRoleOnLogin({
    userId,
    source: 'onboarding-payment',
  })
  await docRef.set({ roleSync, memberRoleSync }, { merge: true })

  await updateOnboardingSession(onboardingSessionId, {
    // Merge only the payment step. A concurrent Discord or Zwift update may be newer.
    steps: { paymentSucceeded: true },
    paymentSucceededAt: paidAt,
    paymentReference: cleanReference,
  })

  return { status: 'succeeded', reference: cleanReference }
}

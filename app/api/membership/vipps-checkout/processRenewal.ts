import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { syncClubMemberRole } from '@/app/utils/discordRoleSync'
import { verifyCheckout } from '../verifyCheckout'

type Trigger = { source: 'membership-confirm'; callerUserId: string } | { source: 'membership-callback' }

export async function processRenewal(reference: string, trigger: Trigger) {
  const docRef = adminDb.collection('payments').doc(`checkout_${reference}`)
  const local = (await docRef.get()).data()
  if (!local) return { status: 'not_found' }

  const userId = String(local.userId || '').trim()
  const confirming = trigger.source === 'membership-confirm'
  if (local.onboardingSessionId || local.onboardingFlow || !userId || userId === 'unknown' ||
      (confirming && trigger.callerUserId !== userId)) return { status: 'forbidden' }

  const coveredThroughYear = local.coveredThroughYear
  if (!Number.isInteger(coveredThroughYear)) return { status: 'failed' }

  // Only the signed-in confirmation may initiate capture for renewals.
  const result = await verifyCheckout(reference, local, confirming)
  if (result.status !== 'succeeded') return result

  const { session, capturedAmount } = result
  const billing = session.billingDetails
  const fullName = String(local.fullName || `${billing?.firstName || ''} ${billing?.lastName || ''}`).trim()
  const now = new Date().toISOString()
  await docRef.set({
    userEmail: String(local.userEmail || billing?.email || '').trim(),
    fullName,
    checkout: {
      reference,
      sessionState: session.sessionState ?? null,
      paymentState: 'CAPTURED',
      capturedAmount,
      [confirming ? 'lastConfirmAt' : 'lastCallbackAt']: now,
      lastSessionInfo: session,
    },
    status: 'succeeded',
    paidAt: local.paidAt || now,
    coveredThroughYear,
    updatedAt: now,
  }, { merge: true })

  await adminDb.collection('memberships').doc(userId).set({
    userId, fullName: fullName || null, currentStatus: 'club', coveredThroughYear,
    lastPaymentId: `checkout_${reference}`, updatedAt: now,
  }, { merge: true })

  const { ensureDefaultCoachProfile } = await import('@/app/lib/ensureCoachProfile')
  await ensureDefaultCoachProfile(userId)
  const roleSync = await syncClubMemberRole({ userId, coveredThroughYear, source: trigger.source })
  await docRef.set({ roleSync }, { merge: true })
  return { status: 'succeeded', sessionState: session.sessionState, paymentState: 'CAPTURED' }
}

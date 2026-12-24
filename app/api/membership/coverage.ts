import type { Transaction } from 'firebase-admin/firestore'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { paymentCoverage } from '@/app/lib/membershipOffer'

function successfulPayments(userId: string) {
  return adminDb.collection('payments')
    .where('userId', '==', userId).where('status', '==', 'succeeded')
}

export async function readMembershipCoverage(userId: string, tx?: Transaction) {
  const query = successfulPayments(userId).select('coversYears', 'coveredThroughYear')
  const paid = tx ? await tx.get(query) : await query.get()
  return paymentCoverage(paid.docs.map(doc => doc.data()))
}

// Serialize refreshes on the member document. A late confirmation must not overwrite
// another payment's years, even when the member has never opened the summary page.
export async function refreshMembership(userId: string, fullName?: string) {
  const ref = adminDb.collection('memberships').doc(userId)
  return adminDb.runTransaction(async tx => {
    const cached = (await tx.get(ref)).data()
    const paid = await tx.get(successfulPayments(userId).select('coversYears', 'coveredThroughYear', 'paidAt', 'vipps.reference'))
    const { coveredYears, coveredThroughYear, currentStatus } = paymentCoverage(paid.docs.map(doc => doc.data()))
    let latest = ''
    let lastPaymentId: string | null = null
    for (const doc of paid.docs) {
      const payment = doc.data()
      if (typeof payment.paidAt === 'string' && payment.paidAt > latest) {
        latest = payment.paidAt
        lastPaymentId = payment.vipps?.reference || doc.id
      }
    }
    const summary = {
      userId, currentStatus, coveredThroughYear, coveredYears: [...coveredYears].sort(),
      lastPaymentId, fullName: fullName || cached?.fullName || null,
    }
    if (coveredThroughYear != null || cached) {
      tx.set(ref, { ...summary, updatedAt: new Date().toISOString() }, { merge: true })
    }
    return summary
  })
}

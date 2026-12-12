import { COLLECTIONS } from '@/app/lib/sharedConstants'
import { adminDb } from '@/app/utils/firebaseAdminConfig'

export async function membershipHistory(...extraPaymentFields: string[]) {
  const [payments, memberships] = await Promise.all([
    adminDb.collection(COLLECTIONS.payments)
      .select('userId', 'discordId', 'status', 'coversYears', 'coveredThroughYear', 'paidAt', 'createdAt', ...extraPaymentFields).get(),
    adminDb.collection(COLLECTIONS.memberships).select('userId', 'lastPaymentId').get(),
  ])
  return {
    payments: payments.docs.map(doc => ({ ...doc.data(), id: doc.id })),
    memberships: memberships.docs.map(doc => ({ ...doc.data(), id: doc.id })),
  }
}

import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { paymentCoverage } from '@/app/lib/membershipOffer'

export async function readMembershipCoverage(userId: string) {
  const paid = await adminDb.collection('payments')
    .where('userId', '==', userId).where('status', '==', 'succeeded')
    .select('coversYears', 'coveredThroughYear').get()
  return paymentCoverage(paid.docs.map(doc => doc.data()))
}

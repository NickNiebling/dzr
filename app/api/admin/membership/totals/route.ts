import { yearlyTotals } from '@/app/lib/difReport'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { COLLECTIONS } from '@/app/lib/sharedConstants'

export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const [payments, memberships] = await Promise.all([
    adminDb.collection(COLLECTIONS.payments)
      .select('userId', 'discordId', 'status', 'coversYears', 'coveredThroughYear', 'paidAt', 'createdAt', 'amountDkk').get(),
    adminDb.collection(COLLECTIONS.memberships).select('userId', 'lastPaymentId').get(),
  ])
  const totals = yearlyTotals(
    payments.docs.map(doc => ({ ...doc.data(), id: doc.id })),
    memberships.docs.map(doc => ({ ...doc.data(), id: doc.id })),
  )
  return NextResponse.json({ totals })
}

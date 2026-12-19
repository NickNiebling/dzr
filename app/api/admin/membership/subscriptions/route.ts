import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { SUBSCRIPTIONS, subscriptionAdminRow, type SubscriptionDoc } from '@/app/lib/membershipSubscription'

export const dynamic = 'force-dynamic'

/** Annual subscriptions for the admin membership page. Expired (never approved) ones are left out. */
export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error

  const snap = await adminDb.collection(SUBSCRIPTIONS).get()
  const rows = snap.docs
    .map(doc => subscriptionAdminRow(doc.data() as SubscriptionDoc))
    .filter(row => row.status !== 'expired')
    .sort((a, b) => a.status.localeCompare(b.status) || a.fullName.localeCompare(b.fullName))
  const active = rows.filter(row => row.status === 'active')
  return NextResponse.json({
    counts: {
      active: active.length,
      pending: rows.filter(row => row.status === 'pending').length,
      stopped: rows.filter(row => row.status === 'stopped').length,
    },
    yearlyDkk: active.reduce((sum, row) => sum + (Number(row.amountDkk) || 0), 0),
    rows,
  })
}

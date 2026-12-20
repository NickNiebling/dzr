import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { GIFTS, type GiftDoc } from '@/app/lib/giftMembership'

export const dynamic = 'force-dynamic'

/** Sold gift memberships, for the admin membership page. Unpaid and abandoned checkouts are left out. */
export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error

  const snap = await adminDb.collection(GIFTS).where('status', 'in', ['paid', 'redeemed']).get()
  const rows = snap.docs
    .map((doc) => {
      const gift = doc.data() as GiftDoc
      return {
        id: doc.id,
        code: gift.code,
        status: gift.status,
        buyerName: gift.buyerName,
        buyerEmail: gift.buyerEmail,
        recipientName: gift.recipientName,
        amountDkk: gift.amountDkk,
        years: gift.coversYears,
        paidAt: gift.paidAt || null,
        redeemedBy: gift.redeemedBy || null,
        redeemedAt: gift.redeemedAt || null,
      }
    })
    .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)))
  const open = rows.filter((row) => row.status === 'paid')
  return NextResponse.json({
    counts: { sold: rows.length, open: open.length, redeemed: rows.length - open.length },
    openDkk: open.reduce((sum, row) => sum + (Number(row.amountDkk) || 0), 0),
    rows,
  })
}

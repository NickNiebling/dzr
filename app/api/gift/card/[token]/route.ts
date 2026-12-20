import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { isCardToken } from '@/app/lib/giftCode'
import { GIFTS, settleGiftCheckout, type GiftDoc } from '@/app/lib/giftMembership'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * The gift card behind a card link. The token in the link is the buyer's receipt: whoever has it
 * sees the code, so it is long and random, and the code is only shown once the gift is paid.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params
    if (!isCardToken(token)) return NextResponse.json({ error: 'Gavekortet findes ikke' }, { status: 404 })
    const ref = adminDb.collection(GIFTS).doc(token)
    let snap = await ref.get()
    if (!snap.exists) return NextResponse.json({ error: 'Gavekortet findes ikke' }, { status: 404 })

    const before = (snap.data() as GiftDoc).status
    if (before === 'created' || before === 'initiated') {
      await settleGiftCheckout(token)
      snap = await ref.get()
    }
    const gift = snap.data() as GiftDoc
    const paid = gift.status === 'paid' || gift.status === 'redeemed'
    return NextResponse.json({
      status: gift.status,
      code: paid ? gift.code : null,
      recipientName: gift.recipientName,
      message: gift.message,
      buyerName: gift.buyerName,
      coversYears: gift.coversYears,
      optionLabel: gift.optionLabel,
      redeemed: gift.status === 'redeemed',
    }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  } catch {
    reportRecurringError('gift.card', 'Gift card lookup failed')
    return NextResponse.json({ error: 'Kunne ikke hente gavekortet' }, { status: 500 })
  }
}

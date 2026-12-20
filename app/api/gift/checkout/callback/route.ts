import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { isVippsCallbackAuthorized } from '@/app/lib/sharedSecret'
import { GIFTS, settleGiftCheckout } from '@/app/lib/giftMembership'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Vipps Checkout callback for gift purchases, so a buyer who closes MobilePay without returning
 * still gets a paid gift. The body only names the reference; the result is read from Vipps.
 * Always 200, so a bad token or unknown reference does not cause retries.
 */
export async function POST(req: Request) {
  try {
    if (!isVippsCallbackAuthorized(req.headers.get('authorization'))) {
      console.warn('Gift checkout callback: invalid authorization token')
      return NextResponse.json({ received: true }, { status: 200 })
    }
    const body = await req.json().catch(() => ({} as any))
    const reference = String(body?.reference || '').trim()
    if (!reference) return NextResponse.json({ received: true }, { status: 200 })

    const found = await adminDb.collection(GIFTS).where('checkout.reference', '==', reference).limit(1).get()
    if (found.empty) {
      console.warn('Gift checkout callback: unknown reference')
      return NextResponse.json({ received: true }, { status: 200 })
    }
    const status = await settleGiftCheckout(found.docs[0].id)
    console.log('Gift checkout callback:', { reference, status })
    return NextResponse.json({ received: true }, { status: 200 })
  } catch {
    reportRecurringError('gift.callback', 'Gift checkout callback failed')
    return NextResponse.json({ received: false }, { status: 200 })
  }
}

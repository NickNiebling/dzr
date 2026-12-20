import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { redeemGift, REDEEM_MESSAGES } from '@/app/lib/giftMembership'
import { SUBSCRIPTIONS } from '@/app/lib/membershipSubscription'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Use a gift code on My pages, for a member who has not paid the gift's year. */
export async function POST(req: Request) {
  try {
    const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
    const userId = String((token as any)?.discordId || (token as any)?.sub || '').trim()
    if (!token || !userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    // A subscriber's next year is charged by the subscription; a gift for it as well would pay twice.
    const subscription = (await adminDb.collection(SUBSCRIPTIONS).doc(userId).get()).data()
    if (subscription?.status === 'active' || subscription?.status === 'pending') {
      return NextResponse.json({
        error: 'Du har automatisk fornyelse. Stop den først, så bliver næste år betalt af gavekortet i stedet.',
      }, { status: 409 })
    }
    // Stopped before approval: the old MobilePay request can still be approved and pay, until Vipps settles it.
    if (subscription?.stopRequested) {
      return NextResponse.json({ error: 'Et tidligere abonnement afventer stadig i MobilePay. Prøv igen om lidt.' }, { status: 409 })
    }

    const body = await req.json().catch(() => ({} as any))
    const result = await redeemGift({ code: String(body?.code || ''), userId, source: 'membership-gift' })
    if (result.status !== 'redeemed') {
      return NextResponse.json({ error: REDEEM_MESSAGES[result.status], status: result.status }, { status: 409 })
    }
    return NextResponse.json({ status: 'redeemed', coveredThroughYear: result.coveredThroughYear }, { status: 200 })
  } catch {
    reportRecurringError('gift.redeem.member', 'Gift redeem on My pages failed')
    return NextResponse.json({ error: 'Kunne ikke indløse gavekortet. Prøv igen.' }, { status: 500 })
  }
}

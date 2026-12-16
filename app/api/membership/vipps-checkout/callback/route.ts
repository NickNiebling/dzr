import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { vippsGetCheckoutSession } from '@/app/api/membership/vippsClient'
import { syncClubMemberRole } from '@/app/utils/discordRoleSync'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Webhook callback from Vipps Checkout when session state changes.
 * This is called by Vipps when the payment is completed, expired, or terminated.
 * 
 * The Checkout API automatically captures the payment, so we just need to
 * verify the state and update our records.
 */
export async function POST(req: Request) {
  try {
    // Verify callback authorization token
    const authHeader = req.headers.get('authorization') || ''
    const expectedToken = process.env.VIPPS_CALLBACK_TOKEN
    if (!expectedToken || expectedToken === 'dzr-callback-token' ||
        (authHeader !== expectedToken && authHeader !== `Bearer ${expectedToken}`)) {
      console.warn('Vipps Checkout callback: Invalid authorization token')
      // Acknowledge without processing to avoid callback retries.
      return NextResponse.json({ received: true }, { status: 200 })
    }

    const body = await req.json().catch(() => ({} as any))
    const reference = String(body?.reference || '').trim()
    
    if (!reference) {
      return NextResponse.json({ error: 'Missing reference' }, { status: 400 })
    }

    // The callback only identifies the order. Checkout success can still be a reservation.
    const session = await vippsGetCheckoutSession(reference).catch(() => {
      console.error('Failed to get checkout session')
      return null
    })
    if (session?.reference !== reference) return NextResponse.json({ received: true })
    const sessionState = session.sessionState ?? null
    const paymentState = session.paymentDetails?.state
    const totals = session.paymentDetails?.aggregate
    const capturedAmount = totals?.capturedAmount?.value

    // Update payment record
    const docRef = adminDb.collection('payments').doc(`checkout_${reference}`)
    const localSnap = await docRef.get()
    const local = localSnap.data()
    if (!local || local.onboardingSessionId || local.currency !== 'DKK') return NextResponse.json({ received: true })
    const expected = Math.round(local.amountDkk * 100)
    const isSuccessful = Number.isSafeInteger(expected) && expected > 0 &&
      paymentState !== 'TERMINATED' && sessionState !== 'PaymentTerminated' && sessionState !== 'SessionExpired' &&
      capturedAmount === expected && totals?.capturedAmount?.currency === 'DKK' &&
      !totals?.refundedAmount?.value && !totals?.cancelledAmount?.value

    await docRef.set({
      checkout: {
        reference,
        sessionState,
        paymentState: paymentState || null,
        capturedAmount: capturedAmount || null,
        lastCallbackAt: new Date().toISOString(),
        lastCallbackBody: body,
        lastSessionInfo: session || null,
      },
      updatedAt: new Date().toISOString(),
    }, { merge: true })

    // If payment is successful and captured, update membership
    if (isSuccessful) {
      const userId = String(local?.userId || '').trim()
      const fullName = String(local?.fullName || session?.billingDetails?.firstName + ' ' + session?.billingDetails?.lastName || '').trim()
      const userEmail = String(local?.userEmail || session?.billingDetails?.email || '').trim()
      const coversYears: number[] = Array.isArray(local?.coversYears) ? local.coversYears : [new Date().getUTCFullYear()]
      const coveredThroughYear = typeof local?.coveredThroughYear === 'number'
        ? local.coveredThroughYear
        : Math.max(...coversYears)

      const paidAt = new Date().toISOString()
      
      await docRef.set({
        userId: userId || 'unknown',
        userEmail,
        fullName,
        paymentProvider: 'vipps-checkout',
        checkout: {
          reference,
          sessionState,
          paymentState: 'CAPTURED',
        },
        status: 'succeeded',
        paidAt,
        updatedAt: paidAt,
      }, { merge: true })

      // Update membership record
      if (userId) {
        await adminDb.collection('memberships').doc(String(userId)).set({
          userId: String(userId),
          fullName: fullName || null,
          currentStatus: 'club',
          coveredThroughYear,
          lastPaymentId: `checkout_${reference}`,
          updatedAt: paidAt,
        }, { merge: true })

        const { ensureDefaultCoachProfile } = await import('@/app/lib/ensureCoachProfile')
        await ensureDefaultCoachProfile(String(userId))

        const roleSync = await syncClubMemberRole({
          userId,
          coveredThroughYear,
          source: 'membership-callback',
        })
        await docRef.set({ roleSync }, { merge: true })
      }
    }

    // Vipps expects a 200 response
    return NextResponse.json({ received: true }, { status: 200 })
  } catch (err: any) {
    console.error('Vipps Checkout callback error:', err)
    // Return 200 to prevent Vipps from retrying
    return NextResponse.json({ error: err?.message || 'Callback processing failed' }, { status: 200 })
  }
}



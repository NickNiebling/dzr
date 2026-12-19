import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { checkoutLookupFailed, vippsCapturePayment, vippsGetCheckoutSession } from '@/app/api/membership/vippsClient'
import { syncClubMemberRole } from '@/app/utils/discordRoleSync'
import { isVippsCallbackAuthorized } from '@/app/lib/sharedSecret'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Webhook callback from Vipps Checkout when session state changes.
 * This is called by Vipps when the payment is completed, expired, or terminated.
 * 
 * The sales unit uses reserve capture, so a successful payment may only be reserved.
 * Members who never return to the confirm page are captured here instead. Membership is
 * granted on a successful payment whether or not the capture succeeds; a failed capture
 * is reported and left for a manual capture in the Vipps portal.
 */
export async function POST(req: Request) {
  try {
    // Only Vipps knows the callback token. Anything else is ignored. Return 200 so a misconfigured
    // token does not cause a retry storm; the confirm page still settles real payments.
    if (!isVippsCallbackAuthorized(req.headers.get('authorization'))) {
      console.warn('Vipps Checkout callback: invalid authorization token')
      return NextResponse.json({ received: true }, { status: 200 })
    }

    const body = await req.json().catch(() => ({} as any))
    const reference = String(body?.reference || '').trim()

    if (!reference) {
      return NextResponse.json({ received: true }, { status: 200 })
    }

    // Only references this site created. The body is never trusted for the payment result.
    const docRef = adminDb.collection('payments').doc(`checkout_${reference}`)
    const localSnap = await docRef.get()
    if (!localSnap.exists) {
      console.warn('Vipps Checkout callback: unknown reference')
      return NextResponse.json({ received: true }, { status: 200 })
    }
    const local = (localSnap.data() || {}) as any

    console.log('Vipps Checkout callback:', { reference, notifiedState: String(body?.sessionState || '') })

    // The payment result comes from Vipps itself, not from the callback body.
    const session = await vippsGetCheckoutSession(reference).catch(checkoutLookupFailed)
    if (!session) {
      return NextResponse.json({ received: true }, { status: 200 })
    }

    const sessionState = String(session?.sessionState || '').trim()
    let paymentState = String(session?.paymentDetails?.state || '').toUpperCase()
    let capturedAmount = Number(session?.paymentDetails?.aggregate?.capturedAmount?.value ?? 0)
    const authorizedAmount = Number(session?.paymentDetails?.aggregate?.authorizedAmount?.value ?? 0)
    const amountValue = Number(session?.paymentDetails?.amount?.value ?? 0)
    const currency = String(session?.paymentDetails?.amount?.currency || 'DKK').toUpperCase()

    // Same capture as the confirm route, for members who close Vipps without returning.
    if (paymentState === 'AUTHORIZED' && capturedAmount === 0 && (authorizedAmount > 0 || amountValue > 0)) {
      const captureAmount = authorizedAmount || amountValue
      try {
        await vippsCapturePayment(reference, captureAmount, currency)
        paymentState = 'CAPTURED'
        capturedAmount = captureAmount
      } catch {
        reportRecurringError('vipps.capture', 'Vipps capture failed')
      }
    }

    const isCaptured = paymentState === 'CAPTURED' || capturedAmount > 0
    const isSuccessful = sessionState === 'PaymentSuccessful' || isCaptured

    await docRef.set({
      checkout: {
        reference,
        sessionState,
        paymentState: paymentState || null,
        capturedAmount: capturedAmount || null,
        lastCallbackAt: new Date().toISOString(),
        lastSessionInfo: session || null,
      },
      updatedAt: new Date().toISOString(),
    }, { merge: true })

    // A reserved payment counts as paid; capture failures are fixed by hand in the portal.
    if (isSuccessful) {
      const userId = String(local?.userId || '').trim()
      const fullName = String(local?.fullName || `${session?.billingDetails?.firstName || ''} ${session?.billingDetails?.lastName || ''}`).trim()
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
          paymentState: paymentState || null,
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
  } catch {
    reportRecurringError('renewal.callback', 'Membership payment callback failed')
    // Return 200 to prevent Vipps from retrying
    return NextResponse.json({ received: false }, { status: 200 })
  }
}



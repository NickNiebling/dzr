import { manualPaymentBlocker, SUBSCRIPTIONS, type SubscriptionDoc } from '@/app/lib/membershipSubscription'
import { paymentCoverage } from '@/app/lib/membershipOffer'
import { reportRecurringError } from '@/packages/shared/recurringError'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { checkoutLookupFailed, vippsCapturePayment, vippsGetCheckoutSession } from '@/app/api/membership/vippsClient'
import { syncClubMemberRole } from '@/app/utils/discordRoleSync'
import { checkGiftRedeemable, normalizeGiftCode } from '@/app/lib/giftCode'

/**
 * Gift memberships. A gift is a membership payment with no member yet: the buyer pays through
 * Vipps Checkout, and the money sits in `gift_memberships/{cardToken}` until somebody redeems the
 * code. Redeeming writes an ordinary `payments/gift_<cardToken>` record for the recipient, so
 * coverage, roles and reports treat it like any other payment. The buyer is never covered.
 */
export const GIFTS = 'gift_memberships'

export type GiftStatus = 'created' | 'initiated' | 'paid' | 'failed' | 'redeemed'

export type GiftDoc = {
  code: string
  status: GiftStatus
  buyerName: string
  buyerEmail: string
  recipientName: string | null
  message: string | null
  amountDkk: number
  currency: 'DKK'
  coversYears: number[]
  coveredThroughYear: number
  optionLabel: string
  checkout: { reference: string; [key: string]: unknown }
  paidAt?: string
  redeemedBy?: string
  redeemedAt?: string
  paymentId?: string
  createdAt: string
  updatedAt: string
}

/** Read the Vipps result for a gift, capture a reserved payment, and record the outcome. */
export async function settleGiftCheckout(cardToken: string): Promise<GiftStatus | null> {
  const ref = adminDb.collection(GIFTS).doc(cardToken)
  const snap = await ref.get()
  if (!snap.exists) return null
  const gift = snap.data() as GiftDoc
  if (gift.status === 'paid' || gift.status === 'redeemed' || gift.status === 'failed') return gift.status

  const reference = String(gift.checkout?.reference || '')
  if (!reference) return gift.status
  const session = await vippsGetCheckoutSession(reference).catch(checkoutLookupFailed)
  if (!session) return gift.status

  const sessionState = String(session?.sessionState || '').trim()
  let paymentState = String(session?.paymentDetails?.state || '').toUpperCase()
  let capturedAmount = Number(session?.paymentDetails?.aggregate?.capturedAmount?.value ?? 0)
  const authorizedAmount = Number(session?.paymentDetails?.aggregate?.authorizedAmount?.value ?? 0)
  const amountValue = Number(session?.paymentDetails?.amount?.value ?? 0)
  const currency = String(session?.paymentDetails?.amount?.currency || 'DKK').toUpperCase()

  // The sales unit uses reserve capture, like the other membership checkouts.
  if (paymentState === 'AUTHORIZED' && capturedAmount === 0 && (authorizedAmount > 0 || amountValue > 0)) {
    const captureAmount = authorizedAmount || amountValue
    try {
      await vippsCapturePayment(reference, captureAmount, currency)
      paymentState = 'CAPTURED'
      capturedAmount = captureAmount
    } catch {
      reportRecurringError('vipps.capture', 'Vipps capture failed for a gift membership')
    }
  }

  const isSuccessful = sessionState === 'PaymentSuccessful' || paymentState === 'CAPTURED' || capturedAmount > 0
  const isTerminalFail = sessionState === 'SessionExpired' || sessionState === 'PaymentTerminated' || paymentState === 'TERMINATED'
  const now = new Date().toISOString()
  const checkout = {
    ...gift.checkout,
    sessionState: sessionState || null,
    paymentState: paymentState || null,
    capturedAmount: capturedAmount || null,
    lastCheckedAt: now,
  }

  // Only move forward from an open state: a concurrent callback and card view must not undo each other.
  return adminDb.runTransaction(async (tx) => {
    const fresh = (await tx.get(ref)).data() as GiftDoc
    if (fresh.status !== 'created' && fresh.status !== 'initiated') return fresh.status
    if (isSuccessful) {
      tx.set(ref, {
        status: 'paid',
        paidAt: now,
        amountDkk: amountValue ? amountValue / 100 : fresh.amountDkk,
        checkout,
        updatedAt: now,
      }, { merge: true })
      return 'paid' as const
    }
    tx.set(ref, { ...(isTerminalFail ? { status: 'failed' } : {}), checkout, updatedAt: now }, { merge: true })
    return isTerminalFail ? 'failed' as const : fresh.status
  })
}

export type RedeemResult =
  | { status: 'redeemed'; active: boolean; coveredThroughYear: number; coversYears: number[]; paymentId: string }
  | { status: 'invalid' | 'used' | 'expired' | 'already_covered' | 'subscribed' | 'settling' }

export const REDEEM_MESSAGES: Record<Exclude<RedeemResult['status'], 'redeemed'>, string> = {
  invalid: 'Ugyldig eller brugt kode. Tjek koden på gavekortet.',
  used: 'Ugyldig eller brugt kode. Tjek koden på gavekortet.',
  expired: 'Gavekortet gælder for et år, der er slut. Skriv til DZR, så finder vi en løsning.',
  subscribed: 'Du har automatisk fornyelse. Stop den først, så bliver næste år betalt af gavekortet i stedet.',
  settling: 'Et tidligere abonnement afventer stadig i MobilePay. Prøv igen om lidt.',
  already_covered: 'Dit kontingent er allerede betalt for de år, gavekortet dækker. Koden er ikke brugt, så du kan give den videre.',
}

/** Give the gift behind `code` to `userId`. Safe against two members using one code at once. */
export async function redeemGift(input: { code: string; userId: string; fullName?: string; source: string }): Promise<RedeemResult> {
  const code = normalizeGiftCode(input.code)
  const userId = String(input.userId || '').trim()
  if (!code || !userId) return { status: 'invalid' }

  const found = await adminDb.collection(GIFTS).where('code', '==', code).limit(1).get()
  if (found.empty) return { status: 'invalid' }
  const giftRef = found.docs[0].ref

  // A buyer who closed Vipps before returning may not be settled yet.
  if (['created', 'initiated'].includes(String(found.docs[0].data()?.status))) {
    await settleGiftCheckout(giftRef.id)
  }

  const paymentId = `gift_${giftRef.id}`
  const paymentRef = adminDb.collection('payments').doc(paymentId)
  const membershipRef = adminDb.collection('memberships').doc(userId)
  const currentYear = new Date().getUTCFullYear()

  const result = await adminDb.runTransaction<RedeemResult>(async (tx) => {
    // Both join and My pages must reject a competing agreement before
    // consuming the code, even if it appeared after opening the form.
    const sub = await tx.get(adminDb.collection(SUBSCRIPTIONS).doc(userId))
    const blocker = manualPaymentBlocker(sub.data() as SubscriptionDoc | undefined)
    if (blocker) return { status: blocker }
    const giftSnap = await tx.get(giftRef)
    const gift = giftSnap.data() as GiftDoc | undefined
    if (!gift) return { status: 'invalid' }
    if (gift.status === 'redeemed') return { status: 'used' }
    if (gift.status !== 'paid') return { status: 'invalid' }

    const membershipSnap = await tx.get(membershipRef)
    const paidSnap = await tx.get(
      adminDb.collection('payments').where('userId', '==', userId).where('status', '==', 'succeeded'),
    )
    const membership = membershipSnap.data() || {}
    const { coveredYears } = paymentCoverage(paidSnap.docs.map(p => p.data()))
    const check = checkGiftRedeemable(gift.coversYears, coveredYears, currentYear)
    if (!check.ok) return { status: check.reason }

    const now = new Date().toISOString()
    for (const year of gift.coversYears) coveredYears.add(year)
    const through = Math.max(...coveredYears)
    const active = coveredYears.has(currentYear)
    const fullName = String(input.fullName || membership.fullName || gift.recipientName || '').trim() || null
    tx.set(paymentRef, {
      userId,
      fullName,
      userEmail: '',
      amountDkk: gift.amountDkk,
      currency: 'DKK',
      paymentProvider: 'gift',
      gift: {
        cardToken: giftRef.id,
        code: gift.code,
        buyerName: gift.buyerName,
        boughtAt: gift.paidAt || gift.createdAt,
        checkoutReference: gift.checkout?.reference || null,
      },
      status: 'succeeded',
      paidAt: now,
      coversYears: gift.coversYears,
      coveredThroughYear: gift.coveredThroughYear,
      source: input.source,
      createdAt: now,
      updatedAt: now,
    })
    tx.set(membershipRef, {
      userId,
      fullName: fullName ?? membership.fullName ?? null,
      currentStatus: active ? 'club' : 'community',
      coveredYears: [...coveredYears].sort(),
      coveredThroughYear: through,
      lastPaymentId: paymentId,
      updatedAt: now,
    }, { merge: true })
    tx.set(giftRef, { status: 'redeemed', redeemedBy: userId, redeemedAt: now, paymentId, updatedAt: now }, { merge: true })
    return { status: 'redeemed', active, coveredThroughYear: through, coversYears: gift.coversYears, paymentId }
  })

  if (result.status === 'redeemed') {
    const { ensureDefaultCoachProfile } = await import('@/app/lib/ensureCoachProfile')
    await ensureDefaultCoachProfile(userId)
    const roleSync = await syncClubMemberRole({ userId, active: result.active, source: input.source })
    await paymentRef.set({ roleSync }, { merge: true })
  }
  return result
}

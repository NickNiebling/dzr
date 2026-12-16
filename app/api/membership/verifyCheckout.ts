import { vippsCapturePayment, vippsGetCheckoutSession, type VippsCheckoutSessionInfo } from './vippsClient'

type Order = {
  paymentProvider?: string
  checkout?: { reference?: string }
  amountDkk?: number
  currency?: string
}

type Result =
  | { status: 'pending' | 'failed' }
  | { status: 'succeeded'; session: VippsCheckoutSessionInfo; capturedAmount: number }

// Only the server-created order and an authenticated Vipps response establish payment.
// A successful Checkout session can still be just a reservation.
export async function verifyCheckout(reference: string, order: Order, allowCapture: boolean): Promise<Result> {
  const expected = Math.round(Number(order.amountDkk) * 100)
  if (order.paymentProvider !== 'vipps-checkout' || order.checkout?.reference !== reference ||
      order.currency !== 'DKK' || !Number.isSafeInteger(expected) || expected <= 0) {
    return { status: 'failed' }
  }

  const session = await vippsGetCheckoutSession(reference)
  if (session?.reference !== reference) return { status: 'pending' }
  const payment = session.paymentDetails
  if (session.sessionState === 'SessionExpired' || session.sessionState === 'PaymentTerminated' ||
      payment?.state === 'TERMINATED') return { status: 'failed' }

  if (!payment || (payment.state !== 'AUTHORIZED' && payment.state !== 'CAPTURED')) {
    return { status: 'pending' }
  }
  const amount = payment.amount
  if (amount?.value !== expected || amount.currency !== order.currency) return { status: 'pending' }

  const totals = payment.aggregate
  const captured = totals?.capturedAmount
  if ((totals?.refundedAmount?.value ?? 0) !== 0 || (totals?.cancelledAmount?.value ?? 0) !== 0 ||
      (captured && captured.currency !== order.currency)) return { status: 'pending' }

  // Checkout can remain AUTHORIZED after capture. Require the actual captured total.
  if (captured?.value === expected) {
    return { status: 'succeeded', session, capturedAmount: expected }
  }

  const authorized = totals?.authorizedAmount
  if (allowCapture && payment.state === 'AUTHORIZED' && (!captured || captured.value === 0) &&
      (!authorized || (authorized.value === expected && authorized.currency === order.currency))) {
    await vippsCapturePayment(reference, expected, order.currency)
    // A successful POST alone is insufficient. Re-read once without another capture.
    return verifyCheckout(reference, order, false)
  }
  return { status: 'pending' }
}

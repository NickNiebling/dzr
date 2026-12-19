import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { resolvePaymentOptions } from '@/app/lib/membershipPaymentOptions'
import {
  SUBSCRIPTIONS,
  createSubscription,
  describeSubscription,
  stopSubscription,
  syncSubscription,
  type SubscriptionDoc,
} from '@/app/lib/membershipSubscription'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

async function callerId(req: Request): Promise<{ userId: string; email: string } | null> {
  const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
  const userId = String((token as any)?.discordId || (token as any)?.sub || '').trim()
  return token && userId ? { userId, email: String((token as any)?.email || '') } : null
}

/** The member's subscription, refreshed from Vipps (this is also the return page's confirmation). */
export async function GET(req: Request) {
  const caller = await callerId(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const sub = await syncSubscription(caller.userId)
    return NextResponse.json({ subscription: describeSubscription(sub) }, { status: 200 })
  } catch {
    reportRecurringError('subscription.read', 'Membership subscription lookup failed')
    const stored = (await adminDb.collection(SUBSCRIPTIONS).doc(caller.userId).get()).data() as SubscriptionDoc | undefined
    return NextResponse.json({ subscription: describeSubscription(stored ?? null) }, { status: 200 })
  }
}

/** Start an annual subscription. The first payment covers the chosen option, if any. */
export async function POST(req: Request) {
  const caller = await callerId(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await req.json().catch(() => ({} as any))
    const amountDkk = Number(body?.amountDkk)
    const fullName = String(body?.fullName || '').trim()
    const selectedOptionId = String(body?.selectedOptionId || '').trim()
    if (!fullName) return NextResponse.json({ error: 'Full name required' }, { status: 400 })

    const settingsDoc = await adminDb.collection('system_settings').doc('global').get()
    const membership = (settingsDoc.data() as any)?.membership || {}
    const minAmount = Number(membership?.minAmountDkk ?? 10)
    const maxAmount = Number(membership?.maxAmountDkk ?? 100)
    if (!Number.isFinite(amountDkk) || amountDkk < minAmount || amountDkk > maxAmount) {
      return NextResponse.json({ error: `Amount must be between ${minAmount} and ${maxAmount} DKK` }, { status: 400 })
    }

    const existing = (await adminDb.collection(SUBSCRIPTIONS).doc(caller.userId).get()).data() as SubscriptionDoc | undefined
    if (existing?.status === 'active') {
      return NextResponse.json({ error: 'Du har allerede et aktivt abonnement' }, { status: 409 })
    }
    if (existing?.status === 'pending' && Date.now() - Date.parse(existing.createdAt) < 15 * 60 * 1000) {
      return NextResponse.json({ error: 'Et abonnement afventer godkendelse i MobilePay' }, { status: 409 })
    }

    // Coverage from succeeded payments, as the summary route computes it.
    const paid = await adminDb.collection('payments')
      .where('userId', '==', caller.userId).where('status', '==', 'succeeded').get()
    const coveredYears = new Set<number>()
    let coveredThroughYear: number | null = null
    paid.forEach((p) => {
      const d = p.data() || {}
      for (const y of Array.isArray(d.coversYears) ? d.coversYears : []) if (typeof y === 'number') coveredYears.add(y)
      if (typeof d.coveredThroughYear === 'number' && (coveredThroughYear == null || d.coveredThroughYear > coveredThroughYear)) {
        coveredThroughYear = d.coveredThroughYear
      }
    })

    let initialYears: number[] = []
    let initialLabel = ''
    if (selectedOptionId) {
      const option = resolvePaymentOptions(membership?.paymentOptions).find(o => o.id === selectedOptionId)
      if (!option) return NextResponse.json({ error: 'Invalid payment option' }, { status: 400 })
      if (option.coversYears.some(y => coveredYears.has(y))) {
        return NextResponse.json({ error: 'Du har allerede betalt for det valgte år' }, { status: 400 })
      }
      initialYears = option.coversYears
      initialLabel = option.label || option.id
    } else if (coveredThroughYear == null || coveredThroughYear < new Date().getUTCFullYear()) {
      // Without a first payment the member must already be covered for this year.
      return NextResponse.json({ error: 'Payment year selection required' }, { status: 400 })
    }

    // Vipps Recurring only accepts https return addresses. Locally that means https://localhost,
    // which the browser cannot open after approval: switch the address back to http by hand.
    const siteUrl = (process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/+$/, '').replace(/^http:\/\/localhost\b/, 'https://localhost')
    const { url } = await createSubscription({
      userId: caller.userId,
      fullName,
      userEmail: caller.email,
      amountDkk,
      coveredThroughYear,
      initialYears,
      initialLabel,
      siteUrl,
    })
    return NextResponse.json({ url }, { status: 200 })
  } catch {
    reportRecurringError('subscription.create', 'Membership subscription create failed')
    return NextResponse.json({ error: 'Kunne ikke oprette abonnement' }, { status: 500 })
  }
}

/** Stop the subscription. Coverage already paid for is kept. */
export async function DELETE(req: Request) {
  const caller = await callerId(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    await stopSubscription(caller.userId)
    return NextResponse.json({ stopped: true }, { status: 200 })
  } catch {
    reportRecurringError('subscription.stop', 'Membership subscription stop failed')
    return NextResponse.json({ error: 'Kunne ikke stoppe abonnement' }, { status: 500 })
  }
}

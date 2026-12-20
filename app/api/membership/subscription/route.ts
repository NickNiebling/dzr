import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { validateMembershipPayment } from '@/app/api/membership/validateMembershipPayment'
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
  let sub: SubscriptionDoc | null
  try {
    sub = await syncSubscription(caller.userId)
  } catch (error) {
    reportReadFailure('sync', error)
    try {
      const stored = (await adminDb.collection(SUBSCRIPTIONS).doc(caller.userId).get()).data() as SubscriptionDoc | undefined
      sub = stored ?? null
    } catch (fallbackError) {
      reportReadFailure('storage', fallbackError)
      return NextResponse.json({ error: 'Kunne ikke hente abonnement' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } })
    }
  }
  return NextResponse.json({ subscription: describeSubscription(sub) }, { headers: { 'Cache-Control': 'private, no-store' } })
}

// Provider messages may contain payment details. Report only known types and numeric codes.
function reportReadFailure(stage: 'sync' | 'storage', error: unknown) {
  const name = error instanceof Error ? error.name : 'Unknown'
  const type = ['Error', 'FirebaseError', 'TypeError', 'TimeoutError', 'AbortError'].includes(name) ? name : 'Unknown'
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown }
  const http = typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 'unknown'
  const grpc = typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 16 ? code : 'unknown'
  reportRecurringError(`subscription.read.${stage}`, `Subscription ${stage} failed type=${type} status=${http} grpc=${grpc}`)
}

/** Start an annual subscription. The first payment covers the chosen option, if any. */
export async function POST(req: Request) {
  const caller = await callerId(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await req.json().catch(() => null)
    const payment = await validateMembershipPayment(caller.userId, body, 'subscription')
    if ('error' in payment) return NextResponse.json({ error: payment.error }, { status: payment.status })
    const { fullName, amountDkk, coversYears, optionLabel } = payment

    // Vipps Recurring only accepts https return addresses. Locally that means https://localhost,
    // which the browser cannot open after approval: switch the address back to http by hand.
    const siteUrl = (process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/+$/, '').replace(/^http:\/\/localhost\b/, 'https://localhost')
    const result = await createSubscription({
      userId: caller.userId,
      fullName,
      userEmail: caller.email,
      amountDkk,
      coveredThroughYear: payment.coveredThroughYear,
      initialYears: coversYears,
      initialLabel: optionLabel,
      siteUrl,
    })
    return NextResponse.json(result, { status: 'error' in result ? 409 : 200 })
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

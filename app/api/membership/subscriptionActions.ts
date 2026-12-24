import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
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

export async function startSubscription(
  caller: { userId: string; email: string },
  body: Parameters<typeof validateMembershipPayment>[1],
  onboarding?: SubscriptionDoc['onboarding'],
) {
  try {
    const payment = await validateMembershipPayment(caller.userId, body, 'subscription')
    if ('error' in payment) return NextResponse.json({ error: payment.error }, { status: payment.status })
    const { fullName, amountDkk, coversYears, optionLabel } = payment

    if (onboarding && !coversYears.length) {
      return NextResponse.json({ error: 'Du er allerede dækket for perioden.' }, { status: 409 })
    }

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
      onboarding,
    })
    return NextResponse.json(result, { status: 'error' in result ? 409 : 200 })
  } catch {
    reportRecurringError('subscription.create', 'Membership subscription create failed')
    return NextResponse.json({ error: 'Kunne ikke oprette abonnement' }, { status: 500 })
  }
}

const headers = { 'Cache-Control': 'private, no-store' }

// Both authentication flows return the same allowlisted view. Only onboarding
// needs to record a paid initial charge on the current session.
export async function readSubscription(
  userId: string,
  complete?: (sub: SubscriptionDoc) => Promise<boolean>,
) {
  let sub: SubscriptionDoc | null
  try {
    sub = await syncSubscription(userId)
  } catch (error) {
    reportReadFailure('sync', error)
    try {
      const stored = (await adminDb.collection(SUBSCRIPTIONS).doc(userId).get()).data() as SubscriptionDoc | undefined
      sub = stored ?? null
    } catch (fallbackError) {
      reportReadFailure('storage', fallbackError)
      return NextResponse.json({ error: 'Kunne ikke hente abonnement' }, { status: 503, headers })
    }
  }
  try {
    const completed = sub && complete ? await complete(sub) : false
    return NextResponse.json({ subscription: describeSubscription(sub), completed }, { headers })
  } catch {
    reportRecurringError('onboarding.subscription', 'Could not confirm initial membership payment')
    return NextResponse.json({ error: 'Kunne ikke bekræfte betalingen' }, { status: 503, headers })
  }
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

export async function endSubscription(userId: string, req: Request) {
  try {
    const expected = req.headers?.get('X-Subscription-Created-At') ?? undefined
    if (await stopSubscription(userId, expected) === 'changed') {
      return NextResponse.json({ error: 'Aftalen er ændret. Tjek den aktuelle status.' }, { status: 409 })
    }
    return NextResponse.json({ stopped: true }, { status: 200 })
  } catch {
    reportRecurringError('subscription.stop', 'Membership subscription stop failed')
    return NextResponse.json({ error: 'Kunne ikke stoppe abonnement' }, { status: 500 })
  }
}

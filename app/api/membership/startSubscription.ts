import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { validateMembershipPayment } from '@/app/api/membership/validateMembershipPayment'
import { createSubscription, type SubscriptionDoc } from '@/app/lib/membershipSubscription'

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

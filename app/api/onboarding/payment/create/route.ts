import { startSubscription } from '@/app/api/membership/subscriptionActions'
import { reportRecurringError } from '@/packages/shared/recurringError'
import { vippsCallbackToken } from '@/app/lib/sharedSecret'
import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { validateMembershipPayment } from '@/app/api/membership/validateMembershipPayment'
import { getOnboardingSessionFromRequest } from '@/app/api/onboarding/_lib/session'
import { vippsCreateCheckoutSession } from '@/app/api/membership/vippsClient'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function getBaseUrl(req: Request): string {
  const envUrl = String(process.env.NEXTAUTH_URL || '').trim()
  if (envUrl) return envUrl.replace(/\/+$/, '')
  const url = new URL(req.url)
  return `${url.protocol}//${url.host}`
}

export async function POST(req: Request) {
  try {
    const onboarding = await getOnboardingSessionFromRequest(req)
    if (!onboarding) return NextResponse.json({ error: 'Missing onboarding session' }, { status: 401 })
    if (!onboarding.session.steps?.discordLinked || !onboarding.session.discordId) {
      return NextResponse.json({ error: 'Discord profile is not linked yet' }, { status: 400 })
    }

    const userId = onboarding.session.discordId.trim()
    const userEmail = onboarding.session.discordEmail || undefined
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const body = await req.json().catch(() => null)
    if (body?.autoRenew === true) {
      return startSubscription({ userId, email: userEmail || '' }, body, {
        sessionId: onboarding.sessionId,
        attribution: onboarding.session.utm || {},
      })
    }
    const payment = await validateMembershipPayment(userId, body, 'checkout')
    if ('error' in payment) return NextResponse.json({ error: payment.error }, { status: payment.status })
    const { fullName, amountDkk, coversYears, optionLabel } = payment

    const referenceBase = `onb-${onboarding.sessionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20)}`
    const reference = `${referenceBase}-${Date.now()}`
      .replace(/[^a-zA-Z0-9-]/g, '-')
      .slice(0, 64)
      .padEnd(8, '0')

    const siteUrl = getBaseUrl(req)
    const returnUrl = `${siteUrl}/join/payment?checkoutReference=${encodeURIComponent(reference)}`
    const isHttps = siteUrl.startsWith('https://')
    const callbackUrl = process.env.VIPPS_ONBOARDING_CALLBACK_URL || (
      isHttps ? `${siteUrl}/api/onboarding/payment/callback` : `https://webhook.site/${reference}`
    )

    await adminDb.collection('payments').doc(`checkout_${reference}`).set({
      onboardingSessionId: onboarding.sessionId,
      onboardingFlow: true,
      userId,
      discordId: userId,
      userEmail: String(userEmail || ''),
      fullName,
      amountDkk,
      currency: 'DKK',
      paymentProvider: 'vipps-checkout',
      checkout: {
        reference,
        state: 'CREATED',
      },
      status: 'created',
      coversYears,
      coveredThroughYear: Math.max(...coversYears),
      attribution: onboarding.session.utm || {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }, { merge: true })

    const nameParts = fullName.split(/\s+/)
    const firstName = nameParts[0] || ''
    const lastName = nameParts.slice(1).join(' ') || ''

    const session = await vippsCreateCheckoutSession({
      type: 'PAYMENT',
      reference,
      transaction: {
        amount: { value: Math.round(amountDkk * 100), currency: 'DKK' },
        paymentDescription: `DZR Membership ${optionLabel}`,
      },
      merchantInfo: {
        returnUrl,
        callbackUrl,
        callbackAuthorizationToken: vippsCallbackToken(),
      },
      prefillCustomer: {
        firstName,
        lastName,
        email: userEmail || undefined,
      },
      configuration: {
        customerInteraction: 'CUSTOMER_PRESENT',
        elements: 'PaymentOnly',
        countries: { supported: ['DK'] },
      },
    })

    const checkoutFrontendUrl = String(session?.checkoutFrontendUrl || '').trim()
    const sessionToken = String(session?.token || '').trim()
    if (!checkoutFrontendUrl || !sessionToken) {
      reportRecurringError('vipps.response', 'Vipps checkout URL or token missing')
      return NextResponse.json({ error: 'Vipps Checkout did not return checkout URL/token' }, { status: 502 })
    }
    const url = `${checkoutFrontendUrl}${checkoutFrontendUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(sessionToken)}`

    await adminDb.collection('payments').doc(`checkout_${reference}`).set({
      checkout: {
        reference,
        token: session.token || null,
        pollingUrl: session.pollingUrl || null,
        state: 'INITIATED',
      },
      status: 'initiated',
      updatedAt: new Date().toISOString(),
    }, { merge: true })

    return NextResponse.json({ reference, url }, { status: 200 })
  } catch (err: any) {
    reportRecurringError('onboarding.create', 'Onboarding payment create failed')
    return NextResponse.json({ error: err?.message || 'Failed to create onboarding payment session' }, { status: 500 })
  }
}

import { reportRecurringError } from '@/packages/shared/recurringError'
import { vippsCallbackToken } from '@/app/lib/sharedSecret'
import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { validateMembershipPayment } from '@/app/api/membership/validateMembershipPayment'
import { vippsCreateCheckoutSession } from '@/app/api/membership/vippsClient'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Create a Vipps Checkout session for membership payment.
 * 
 * The Checkout API automatically handles capture when the payment is completed,
 * which works better for Danish/Finnish sales units where the ePayment API
 * capture can be problematic.
 * 
 * See: https://developer.vippsmobilepay.com/docs/APIs/checkout-api/
 */
export async function POST(req: Request) {
  try {
    const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const userId = String(token.discordId || token.sub || '').trim()
    const userEmail = token.email || undefined
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const body = await req.json().catch(() => null)
    const payment = await validateMembershipPayment(userId, body, 'checkout')
    if ('error' in payment) return NextResponse.json({ error: payment.error }, { status: payment.status })
    const { fullName, amountDkk, coversYears, optionLabel } = payment

    // Checkout reference must be unique and match ^[a-zA-Z0-9-]{8,64}$
    const referenceBase = `dzr-${String(userId).replace(/[^a-zA-Z0-9]/g, '') || 'user'}`
    const reference = `${referenceBase}-${Date.now()}`
      .replace(/[^a-zA-Z0-9-]/g, '-')
      .slice(0, 64)
      .padEnd(8, '0')

    const siteUrl = (process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
    const returnUrl = `${siteUrl}/members-zone/my-pages?tab=1&checkoutReference=${encodeURIComponent(reference)}`
    
    // Vipps requires HTTPS for callback URLs. In development (localhost), we need a real HTTPS URL.
    // Option 1: Set VIPPS_CALLBACK_URL env var to your ngrok/deployed URL
    // Option 2: Use a webhook testing service like webhook.site
    // The callback won't work in dev without a real URL, but the confirm endpoint handles it.
    const isHttps = siteUrl.startsWith('https://')
    const callbackUrl = process.env.VIPPS_CALLBACK_URL || (isHttps 
      ? `${siteUrl}/api/membership/vipps-checkout/callback`
      : `https://webhook.site/${reference}`) // Webhook.site for dev testing

    // Store a "created" payment record immediately
    await adminDb.collection('payments').doc(`checkout_${reference}`).set({
      userId: String(userId),
      userEmail: String(userEmail || ''),
      fullName: String(fullName),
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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }, { merge: true })

    // Split full name into first and last name for prefill
    const nameParts = fullName.trim().split(/\s+/)
    const firstName = nameParts[0] || ''
    const lastName = nameParts.slice(1).join(' ') || ''

    // Build merchantInfo - callbackUrl and token are always required by Vipps
    const merchantInfo = {
      returnUrl,
      callbackUrl,
      callbackAuthorizationToken: vippsCallbackToken(),
    }

    const session = await vippsCreateCheckoutSession({
      type: 'PAYMENT',
      reference,
      transaction: {
        amount: { value: Math.round(amountDkk * 100), currency: 'DKK' },
        paymentDescription: `DZR Membership ${optionLabel}`,
      },
      merchantInfo,
      prefillCustomer: {
        firstName,
        lastName,
        email: userEmail || undefined,
      },
      configuration: {
        customerInteraction: 'CUSTOMER_PRESENT',
        // PaymentOnly for digital goods (no shipping needed)
        elements: 'PaymentOnly',
        countries: { supported: ['DK'] },
      },
    })
    
    console.log('Vipps Checkout session response:', JSON.stringify(session, null, 2))

    const checkoutFrontendUrl = session?.checkoutFrontendUrl || ''
    const sessionToken = session?.token || ''
    if (!checkoutFrontendUrl || !sessionToken) {
      reportRecurringError('vipps.response', 'Vipps checkout URL or token missing')
      return NextResponse.json({ error: 'Vipps Checkout did not return checkoutFrontendUrl or token' }, { status: 502 })
    }
    
    // Append token to the checkout URL - Vipps requires this for redirect flow
    const checkoutUrlWithToken = `${checkoutFrontendUrl}${checkoutFrontendUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(sessionToken)}`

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

    return NextResponse.json({ url: checkoutUrlWithToken, reference }, { status: 200 })
  } catch (err: any) {
    reportRecurringError('renewal.create', 'Membership payment create failed')
    return NextResponse.json({ error: err?.message || 'Checkout failed' }, { status: 500 })
  }
}


import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { resolvePaymentOptions, usesPaymentOptionFallback } from '@/app/lib/membershipPaymentOptions'
import { callbackConfig } from '@/app/api/membership/checkoutCallback'
import { vippsCreateCheckoutSession } from '@/app/api/membership/vippsClient'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(req: Request) {
  try {
    const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await req.json()
    const amountDkk = Number(body?.amountDkk)
    const fullName = String(body?.fullName || '').trim()
    const selectedOptionId = String(body?.selectedOptionId || '').trim()
    if (!amountDkk || amountDkk <= 0) return NextResponse.json({ error: 'Invalid amount' }, { status: 400 })
    if (!fullName) return NextResponse.json({ error: 'Full name required' }, { status: 400 })
    if (!selectedOptionId) return NextResponse.json({ error: 'Payment year selection required' }, { status: 400 })

    const settingsDoc = await adminDb.collection('system_settings').doc('global').get()
    const membership = (settingsDoc.exists ? (settingsDoc.data() as any)?.membership : null) || {}
    const minAmount = Number(membership?.minAmountDkk ?? 10)
    const maxAmount = Number(membership?.maxAmountDkk ?? 100)
    if (amountDkk < minAmount || amountDkk > maxAmount) {
      return NextResponse.json({ error: `Amount must be between ${minAmount} and ${maxAmount} DKK` }, { status: 400 })
    }
    if (usesPaymentOptionFallback(membership?.paymentOptions)) {
      console.error('[membership] paymentOptions missing; renewal payment is using the current-year fallback')
    }
    const paymentOptions = resolvePaymentOptions(membership?.paymentOptions)
    const selected = paymentOptions.find(o => String(o?.id || '') === selectedOptionId)
    if (!selected || !Array.isArray(selected.coversYears) || selected.coversYears.length === 0) {
      return NextResponse.json({ error: 'Invalid payment option' }, { status: 400 })
    }

    const userId = String(token.discordId || token.sub || '').trim()
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const userEmail = (token as any)?.email || undefined

    const optionLabel = selected.label || selected.id

    // Checkout reference must be unique and match ^[a-zA-Z0-9-]{8,64}$
    const referenceBase = `dzr-${String(userId).replace(/[^a-zA-Z0-9]/g, '') || 'user'}`
    const reference = `${referenceBase}-${Date.now()}`
      .replace(/[^a-zA-Z0-9-]/g, '-')
      .slice(0, 64)
      .padEnd(8, '0')

    const siteUrl = (process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
    const returnUrl = `${siteUrl}/members-zone/my-pages?tab=1&checkoutReference=${encodeURIComponent(reference)}`

    const callbackUrl = process.env.VIPPS_CALLBACK_URL || `${siteUrl}/api/membership/vipps-checkout/callback`
    const callback = callbackConfig(callbackUrl)
    if (!callback) {
      return NextResponse.json({ error: 'Payment callback is not configured' }, { status: 503 })
    }

    await adminDb.collection('payments').doc(`checkout_${reference}`).set({
      userId: String(userId),
      userEmail: String(userEmail || ''),
      fullName: String(fullName),
      amountDkk: Number(amountDkk),
      currency: 'DKK',
      paymentProvider: 'vipps-checkout',
      checkout: {
        reference,
        state: 'CREATED',
      },
      status: 'created',
      coversYears: selected.coversYears,
      coveredThroughYear: Math.max(...selected.coversYears),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }, { merge: true })

    // Split full name into first and last name for prefill
    const nameParts = fullName.trim().split(/\s+/)
    const firstName = nameParts[0] || ''
    const lastName = nameParts.slice(1).join(' ') || ''

    const session = await vippsCreateCheckoutSession({
      type: 'PAYMENT',
      reference,
      transaction: {
        amount: { value: Math.round(amountDkk * 100), currency: 'DKK' },
        paymentDescription: `DZR Membership ${optionLabel}`,
      },
      merchantInfo: { returnUrl, ...callback },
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

    const checkoutFrontendUrl = session?.checkoutFrontendUrl || ''
    const sessionToken = session?.token || ''
    if (!checkoutFrontendUrl || !sessionToken) {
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
    console.error('Vipps Checkout error:', err)
    return NextResponse.json({ error: err?.message || 'Checkout failed' }, { status: 500 })
  }
}


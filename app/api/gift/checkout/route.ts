import { reportRecurringError } from '@/packages/shared/recurringError'
import { vippsCallbackToken } from '@/app/lib/sharedSecret'
import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { resolvePaymentOptions } from '@/app/lib/membershipPaymentOptions'
import { vippsCreateCheckoutSession } from '@/app/api/membership/vippsClient'
import { generateCardToken, generateGiftCode } from '@/app/lib/giftCode'
import { GIFTS, type GiftDoc } from '@/app/lib/giftMembership'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function clip(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max)
}

function getBaseUrl(req: Request): string {
  const envUrl = String(process.env.NEXTAUTH_URL || '').trim()
  if (envUrl) return envUrl.replace(/\/+$/, '')
  const url = new URL(req.url)
  return `${url.protocol}//${url.host}`
}

/** Buy a gift membership. Public: the buyer does not need to be a member or log in. */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({} as any))
    const amountDkk = Number(body?.amountDkk)
    const buyerName = clip(body?.buyerName, 100)
    const buyerEmail = clip(body?.buyerEmail, 200)
    const recipientName = clip(body?.recipientName, 80) || null
    const message = clip(body?.message, 300) || null
    const selectedOptionId = clip(body?.selectedOptionId, 50)
    if (!buyerName) return NextResponse.json({ error: 'Skriv dit navn' }, { status: 400 })
    if (!EMAIL.test(buyerEmail)) return NextResponse.json({ error: 'Skriv en gyldig e-mail' }, { status: 400 })
    if (!selectedOptionId) return NextResponse.json({ error: 'Vælg hvilket år gaven skal dække' }, { status: 400 })

    const settingsDoc = await adminDb.collection('system_settings').doc('global').get()
    const membership = (settingsDoc.exists ? (settingsDoc.data() as any)?.membership : null) || {}
    const minAmount = Number(membership?.minAmountDkk ?? 10)
    const maxAmount = Number(membership?.maxAmountDkk ?? 100)
    if (!Number.isFinite(amountDkk) || amountDkk < minAmount || amountDkk > maxAmount) {
      return NextResponse.json({ error: `Beløbet skal være mellem ${minAmount} og ${maxAmount} kr.` }, { status: 400 })
    }
    const selected = resolvePaymentOptions(membership?.paymentOptions).find((o) => o.id === selectedOptionId)
    if (!selected) return NextResponse.json({ error: 'Ugyldig periode' }, { status: 400 })

    const cardToken = generateCardToken()
    // Vipps references match ^[a-zA-Z0-9-]{8,64}$ and must be unique.
    const reference = `gift-${cardToken.replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}-${Date.now()}`
    let code = generateGiftCode()
    // Codes are random enough that a clash is unlikely, but a clash would give away someone else's gift.
    for (let i = 0; i < 5 && !(await adminDb.collection(GIFTS).where('code', '==', code).limit(1).get()).empty; i++) {
      code = generateGiftCode()
    }

    const siteUrl = getBaseUrl(req)
    const returnUrl = `${siteUrl}/gave/kort/${cardToken}`
    const callbackUrl = process.env.VIPPS_GIFT_CALLBACK_URL || (
      siteUrl.startsWith('https://') ? `${siteUrl}/api/gift/checkout/callback` : `https://webhook.site/${reference}`
    )

    const now = new Date().toISOString()
    const optionLabel = selected.label || selected.id
    const gift: GiftDoc = {
      code,
      status: 'created',
      buyerName,
      buyerEmail,
      recipientName,
      message,
      amountDkk,
      currency: 'DKK',
      coversYears: selected.coversYears,
      coveredThroughYear: Math.max(...selected.coversYears),
      optionLabel,
      checkout: { reference, state: 'CREATED' },
      createdAt: now,
      updatedAt: now,
    }
    const giftRef = adminDb.collection(GIFTS).doc(cardToken)
    await giftRef.set(gift)

    const nameParts = buyerName.split(/\s+/)
    const session = await vippsCreateCheckoutSession({
      type: 'PAYMENT',
      reference,
      transaction: {
        amount: { value: Math.round(amountDkk * 100), currency: 'DKK' },
        paymentDescription: `DZR gavemedlemskab ${optionLabel}`,
      },
      merchantInfo: {
        returnUrl,
        callbackUrl,
        callbackAuthorizationToken: vippsCallbackToken(),
      },
      prefillCustomer: {
        firstName: nameParts[0] || '',
        lastName: nameParts.slice(1).join(' ') || '',
        email: buyerEmail,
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
      return NextResponse.json({ error: 'MobilePay svarede ikke som forventet. Prøv igen.' }, { status: 502 })
    }
    await giftRef.set({
      status: 'initiated',
      checkout: { reference, state: 'INITIATED', pollingUrl: session.pollingUrl || null },
      updatedAt: new Date().toISOString(),
    }, { merge: true })

    const url = `${checkoutFrontendUrl}${checkoutFrontendUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(sessionToken)}`
    return NextResponse.json({ url, cardUrl: `/gave/kort/${cardToken}` }, { status: 200 })
  } catch {
    reportRecurringError('gift.create', 'Gift membership checkout create failed')
    return NextResponse.json({ error: 'Kunne ikke starte betalingen. Prøv igen.' }, { status: 500 })
  }
}

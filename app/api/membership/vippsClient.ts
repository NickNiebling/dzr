import { reportRecurringError } from '@/packages/shared/recurringError'

/**
 * Vipps MobilePay Checkout API Client
 * 
 * Uses the Checkout API which automatically handles capture.
 * See: https://developer.vippsmobilepay.com/docs/APIs/checkout-api/
 */

type VippsEnv = {
  baseUrl: string
  clientId: string
  clientSecret: string
  subscriptionKey: string
  merchantSerialNumber: string
  systemName: string
  systemVersion: string
  pluginName: string
  pluginVersion: string
}

let cachedToken: { token: string; expiresAtMs: number } | null = null

function makeIdempotencyKey(): string {
  const k =
    (globalThis as any)?.crypto?.randomUUID?.() ||
    `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return String(k).slice(0, 50)
}

function getVippsEnv(): VippsEnv {
  const baseUrl = (process.env.VIPPS_BASE_URL || 'https://apitest.vipps.no').replace(/\/+$/, '')
  const clientId = String(process.env.VIPPS_CLIENT_ID || '').trim()
  const clientSecret = String(process.env.VIPPS_CLIENT_SECRET || '').trim()
  const subscriptionKey = String(process.env.VIPPS_SUBSCRIPTION_KEY || '').trim()
  const merchantSerialNumber = String(process.env.VIPPS_MERCHANT_SERIAL_NUMBER || '').trim()

  if (!clientId || !clientSecret || !subscriptionKey || !merchantSerialNumber) {
    throw new Error('Vipps/MobilePay is not configured (missing VIPPS_* env vars)')
  }

  return {
    baseUrl,
    clientId,
    clientSecret,
    subscriptionKey,
    merchantSerialNumber,
    systemName: String(process.env.VIPPS_SYSTEM_NAME || 'DZR'),
    systemVersion: String(process.env.VIPPS_SYSTEM_VERSION || '1.0.0'),
    pluginName: String(process.env.VIPPS_PLUGIN_NAME || 'dzr-nextjs'),
    pluginVersion: String(process.env.VIPPS_PLUGIN_VERSION || '1.0.0'),
  }
}

async function getAccessToken(): Promise<string> {
  const now = Date.now()
  if (cachedToken && cachedToken.expiresAtMs - now > 30_000) {
    console.log(`Using cached Vipps token (expires in ${Math.round((cachedToken.expiresAtMs - now) / 1000)}s)`)
    return cachedToken.token
  }

  console.log('Fetching new Vipps access token...')
  const env = getVippsEnv()
  const resp = await fetch(`${env.baseUrl}/accessToken/get`, {
    method: 'POST',
    headers: {
      'client_id': env.clientId,
      'client_secret': env.clientSecret,
      'Ocp-Apim-Subscription-Key': env.subscriptionKey,
    },
  })

  const data = await resp.json().catch(() => ({} as any))
  if (!resp.ok) {
    // Callers report once per operation. Never send provider payloads to Sentry.
    throw new Error(data?.error_description || data?.error || `Vipps access token failed (${resp.status})`)
  }

  const token = String(data?.access_token || '').trim()
  const expiresIn = Number(data?.expires_in || 0)
  if (!token || !expiresIn) {
    throw new Error('Vipps access token response missing access_token/expires_in')
  }

  console.log(`Got new Vipps access token (expires in ${expiresIn}s)`)
  cachedToken = { token, expiresAtMs: now + expiresIn * 1000 }
  return token
}

async function vippsRequest<T>(path: string, init: RequestInit & { headers?: Record<string, string> } = {}, retried = false): Promise<T> {
  const env = getVippsEnv()
  const token = await getAccessToken()

  const urlPath = path.startsWith('/') ? path : `/${path}`
  const fullUrl = `${env.baseUrl}${urlPath}`
  console.log(`Vipps API ${init.method || 'GET'} ${urlPath} (retried: ${retried})`)
  
  const resp = await fetch(fullUrl, {
    ...init,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Ocp-Apim-Subscription-Key': env.subscriptionKey,
      'Merchant-Serial-Number': env.merchantSerialNumber,
      'Vipps-System-Name': env.systemName,
      'Vipps-System-Version': env.systemVersion,
      'Vipps-System-Plugin-Name': env.pluginName,
      'Vipps-System-Plugin-Version': env.pluginVersion,
      ...(init.headers || {}),
    },
  })

  const raw = await resp.text().catch(() => '')
  let data: any = {}
  try {
    data = raw ? JSON.parse(raw) : {}
  } catch {
    data = {}
  }

  console.log(`Vipps API response: ${resp.status} ${resp.statusText}`)

  // If 401 and we haven't retried yet, clear token cache and retry once
  if (resp.status === 401 && !retried) {
    console.log('Vipps token rejected (401), clearing cache and retrying with fresh token...')
    cachedToken = null
    return vippsRequest<T>(path, init, true)
  }

  if (!resp.ok) {
    const details =
      data?.message ||
      data?.error ||
      data?.error_description ||
      (raw ? raw.slice(0, 2000) : '')
    // Let callers distinguish expired sessions without logging the response twice.
    throw Object.assign(new Error(`Vipps API failed (${resp.status})${details ? `: ${details}` : ''}`), { status: resp.status })
  }
  return (data || {}) as T
}

// ============================================================================
// VIPPS CHECKOUT API
// ============================================================================

export type VippsCheckoutSessionRequest = {
  type: 'PAYMENT'
  reference: string
  transaction: {
    amount: { value: number; currency: string }
    paymentDescription?: string
  }
  merchantInfo: {
    callbackUrl: string
    returnUrl: string
    callbackAuthorizationToken?: string
    termsAndConditionsUrl?: string
  }
  prefillCustomer?: {
    firstName?: string
    lastName?: string
    email?: string
    phoneNumber?: string
  }
  configuration?: {
    customerInteraction?: 'CUSTOMER_PRESENT' | 'CUSTOMER_NOT_PRESENT'
    elements?: 'PaymentOnly' | 'Full'
    countries?: { supported?: string[] }
  }
}

export type VippsCheckoutSessionResponse = {
  token?: string
  checkoutFrontendUrl?: string
  pollingUrl?: string
  [k: string]: any
}

/**
 * Create a Vipps Checkout session.
 * The user will be redirected to checkoutFrontendUrl to complete payment.
 * Capture is handled automatically by Checkout API - no manual capture needed!
 */
export async function vippsCreateCheckoutSession(body: VippsCheckoutSessionRequest): Promise<VippsCheckoutSessionResponse> {
  const env = getVippsEnv()
  return await vippsRequest<VippsCheckoutSessionResponse>('/checkout/v3/session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': makeIdempotencyKey(),
      'client_id': env.clientId,
      'client_secret': env.clientSecret,
    },
    body: JSON.stringify(body),
  })
}

export type VippsCheckoutSessionInfo = {
  reference?: string
  sessionState?: 'SessionCreated' | 'PaymentInitiated' | 'SessionExpired' | 'PaymentSuccessful' | 'PaymentTerminated'
  paymentDetails?: {
    amount?: { value?: number; currency?: string }
    state?: 'CREATED' | 'AUTHORIZED' | 'CAPTURED' | 'TERMINATED'
    aggregate?: {
      cancelledAmount?: { value?: number; currency?: string }
      capturedAmount?: { value?: number; currency?: string }
      refundedAmount?: { value?: number; currency?: string }
      authorizedAmount?: { value?: number; currency?: string }
    }
  }
  billingDetails?: {
    firstName?: string
    lastName?: string
    email?: string
    phoneNumber?: string
  }
  [k: string]: any
}

// A 404 alone does not establish expiry. Keep the existing fallback for all callers.
export function checkoutLookupFailed(err: unknown): null {
  const missing = err instanceof Error && 'status' in err && err.status === 404
  const key = missing ? 'vipps.session.notFound' : 'vipps.session.failed'
  reportRecurringError(key, missing ? 'Vipps checkout lookup failed (404)' : 'Vipps checkout lookup failed')
  return null
}

/**
 * Get information about a Checkout session.
 * Use this to check if payment was successful and captured.
 */
export async function vippsGetCheckoutSession(reference: string): Promise<VippsCheckoutSessionInfo> {
  const env = getVippsEnv()
  const safe = encodeURIComponent(reference)
  return await vippsRequest<VippsCheckoutSessionInfo>(`/checkout/v3/session/${safe}`, {
    method: 'GET',
    headers: {
      'client_id': env.clientId,
      'client_secret': env.clientSecret,
    },
  })
}

// ============================================================================
// EPAYMENT API - Capture (for Reserve Capture merchant accounts)
// ============================================================================

/**
 * Capture an authorized payment.
 * Only needed if merchant account is in "Reserve Capture" mode.
 * In "Direct Capture" mode, payments are captured automatically.
 */
export async function vippsCapturePayment(reference: string, amountValue: number, currency: string = 'DKK'): Promise<any> {
  console.log(`Capturing payment ${reference} for ${amountValue} ${currency}...`)
  try {
    return await capturePaymentOnce(reference, amountValue, currency)
  } catch (err) {
    // The confirm page and the callback often capture the same payment at once; Vipps refuses the
    // second. If the payment is already captured, that is success, not a capture failure.
    const session = await vippsGetCheckoutSession(reference).catch(() => null)
    if (Number(session?.paymentDetails?.aggregate?.capturedAmount?.value ?? 0) > 0) return { alreadyCaptured: true }
    throw err
  }
}

async function capturePaymentOnce(reference: string, amountValue: number, currency: string): Promise<any> {
  const env = getVippsEnv()
  const safe = encodeURIComponent(reference)
  return await vippsRequest<any>(`/epayment/v1/payments/${safe}/capture`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': makeIdempotencyKey(),
      'client_id': env.clientId,
      'client_secret': env.clientSecret,
    },
    body: JSON.stringify({
      modificationAmount: {
        value: amountValue,
        currency,
      },
    }),
  })
}

// ============================================================================
// RECURRING API - annual membership subscriptions
// See: https://developer.vippsmobilepay.com/docs/APIs/recurring-api/
// ============================================================================

export type VippsAgreementStatus = 'PENDING' | 'ACTIVE' | 'STOPPED' | 'EXPIRED'

export type VippsChargeStatus =
  | 'PENDING' | 'DUE' | 'PROCESSING' | 'RESERVED' | 'CHARGED' | 'PARTIALLY_CAPTURED'
  | 'FAILED' | 'CANCELLED' | 'REFUNDED' | 'PARTIALLY_REFUNDED'

export type VippsAgreement = {
  status?: VippsAgreementStatus
  vippsConfirmationUrl?: string | null
  pricing?: { type?: string; amount?: number; currency?: string }
  start?: string | null
  stop?: string | null
  [k: string]: any
}

export type VippsCharge = {
  id: string
  status?: VippsChargeStatus
  type?: string
  amount?: number
  due?: string
  transactionType?: string
  failureReason?: string | null
  summary?: { captured?: number; refunded?: number; cancelled?: number }
  [k: string]: any
}

// Vipps rejects a repeated Idempotency-Key with a different body, so keys that must not create
// a second charge are derived from what they create. Allowed: 1-50 chars, no # ? / \.
function stableKey(...parts: string[]): string {
  return parts.join('-').replace(/[#?/\\]/g, '_').slice(0, 50)
}

export async function vippsCreateAgreement(body: {
  amountOre: number
  productName: string
  merchantRedirectUrl: string
  merchantAgreementUrl: string
  initialCharge?: { amountOre: number; description: string }
}): Promise<{ agreementId: string; vippsConfirmationUrl: string; chargeId?: string }> {
  return await vippsRequest('/recurring/v3/agreements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': makeIdempotencyKey() },
    body: JSON.stringify({
      pricing: { type: 'LEGACY', amount: body.amountOre, currency: 'DKK' },
      interval: { unit: 'YEAR', count: 1 },
      merchantRedirectUrl: body.merchantRedirectUrl,
      merchantAgreementUrl: body.merchantAgreementUrl,
      productName: body.productName,
      ...(body.initialCharge ? {
        initialCharge: {
          amount: body.initialCharge.amountOre,
          description: body.initialCharge.description,
          // The sales unit is set to reserve capture; charges are captured by the site.
          transactionType: 'RESERVE_CAPTURE',
        },
      } : {}),
    }),
  })
}

export async function vippsGetAgreement(agreementId: string): Promise<VippsAgreement> {
  return await vippsRequest(`/recurring/v3/agreements/${encodeURIComponent(agreementId)}`, { method: 'GET' })
}

export async function vippsListCharges(agreementId: string): Promise<VippsCharge[]> {
  const data = await vippsRequest<any>(`/recurring/v3/agreements/${encodeURIComponent(agreementId)}/charges`, { method: 'GET' })
  return Array.isArray(data) ? data : []
}

export async function vippsCreateCharge(agreementId: string, charge: {
  amountOre: number
  description: string
  due: string
  year: number
  /** Earlier failed charges for this year; each retry needs its own key, or Vipps replays the failed one. */
  attempt?: number
}): Promise<{ chargeId: string }> {
  return await vippsRequest(`/recurring/v3/agreements/${encodeURIComponent(agreementId)}/charges`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': charge.attempt
      ? stableKey('charge', agreementId, String(charge.year), `r${charge.attempt}`)
      : stableKey('charge', agreementId, String(charge.year)) },
    body: JSON.stringify({
      amount: charge.amountOre,
      description: charge.description,
      due: charge.due,
      retryDays: 14,
      transactionType: 'RESERVE_CAPTURE',
    }),
  })
}

export async function vippsCaptureCharge(agreementId: string, chargeId: string, amountOre: number): Promise<void> {
  const path = `/recurring/v3/agreements/${encodeURIComponent(agreementId)}/charges/${encodeURIComponent(chargeId)}/capture`
  await vippsRequest(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', // New key each hour: a repeated key replays the first answer, so a failed capture
    // could otherwise never be retried. Capturing an already captured charge is refused by Vipps.
    'Idempotency-Key': stableKey('capture', chargeId, new Date().toISOString().slice(0, 13).replace(/\D/g, '')) },
    body: JSON.stringify({ amount: amountOre, description: 'DZR membership' }),
  })
}

export async function vippsStopAgreement(agreementId: string): Promise<void> {
  await vippsRequest(`/recurring/v3/agreements/${encodeURIComponent(agreementId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': stableKey('stop', agreementId) },
    body: JSON.stringify({ status: 'STOPPED' }),
  })
}

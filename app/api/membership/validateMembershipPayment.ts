import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { reportRecurringError } from '@/packages/shared/recurringError'
import { replaceBlocker, SUBSCRIPTIONS } from '@/app/lib/membershipSubscription'
import {
  membershipYear,
  paymentCoverage,
  paymentOptionIssue,
  resolvePaymentOptions,
  usesPaymentOptionFallback,
} from '@/app/lib/membershipPaymentOptions'

type ValidationResult =
  | { error: string; status: number }
  | { amountDkk: number; fullName: string; coversYears: number[]; optionLabel: string; coveredThroughYear: number | null }

async function checkoutBlocker(userId: string) {
  const sub = (await adminDb.collection(SUBSCRIPTIONS).doc(userId).get()).data()
  if (sub?.status === 'active' || sub?.status === 'pending') {
    return 'Du har automatisk fornyelse. Stop den først, hvis du vil betale manuelt.'
  }
  if (sub?.stopRequested) return 'Et tidligere abonnement afventer stadig i MobilePay. Prøv igen om lidt.'
  return null
}

/** Use the authenticated Discord ID and saved settings. Never take coverage from the request. */
export async function validateMembershipPayment(
  userId: string,
  body: { amountDkk?: unknown; fullName?: unknown; selectedOptionId?: unknown } | null,
  mode: 'checkout' | 'subscription',
): Promise<ValidationResult> {
  const fullName = typeof body?.fullName === 'string' ? body.fullName.trim() : ''
  const amountDkk = body?.amountDkk
  const optionId = body?.selectedOptionId ?? ''
  if (!fullName) return { error: 'Full name required', status: 400 }
  if (typeof optionId !== 'string' || (!optionId.trim() && mode === 'checkout')) {
    return { error: 'Payment year selection required', status: 400 }
  }
  if (typeof amountDkk !== 'number' || amountDkk <= 0) return { error: 'Invalid amount', status: 400 }
  const ore = Math.round(amountDkk * 100)
  if (!Number.isSafeInteger(ore) || ore / 100 !== amountDkk) {
    return { error: 'Invalid amount', status: 400 }
  }

  const settings = (await adminDb.collection('system_settings').doc('global').get()).data()?.membership
  const min = settings?.minAmountDkk
  const max = settings?.maxAmountDkk
  if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || min > max) {
    return { error: 'Kontingentet er ikke sat korrekt op. Kontakt DZR.', status: 503 }
  }
  if (amountDkk < min || amountDkk > max) {
    return { error: `Amount must be between ${min} and ${max} DKK`, status: 400 }
  }

  // replaceBlocker can settle a pending charge. Read coverage only after it finishes.
  const blocker = mode === 'subscription' ? await replaceBlocker(userId) : await checkoutBlocker(userId)
  if (blocker) return { error: blocker, status: 409 }
  const paid = await adminDb.collection('payments')
    .where('userId', '==', userId).where('status', '==', 'succeeded')
    .select('coversYears', 'coveredThroughYear').get()
  const { coveredYears, coveredThroughYear } = paymentCoverage(paid.docs.map(doc => doc.data()))
  const now = new Date()
  const year = membershipYear(now)
  if (!optionId.trim()) {
    // A covered member can sign up for automatic renewal without an initial charge.
    if (!coveredYears.has(year)) return { error: 'Payment year selection required', status: 400 }
    return { amountDkk, fullName, coversYears: [], optionLabel: '', coveredThroughYear }
  }

  if (usesPaymentOptionFallback(settings.paymentOptions)) {
    reportRecurringError('membership.paymentOptions', '[membership] paymentOptions missing; using the current-year fallback')
  }
  const selected = resolvePaymentOptions(settings.paymentOptions, now).find(o => o.id === optionId.trim())
  if (!selected) return { error: 'Invalid payment option', status: 400 }
  const issue = paymentOptionIssue(selected, coveredYears, year)
  if (issue === 'covered') return { error: 'Du har allerede betalt for det valgte år', status: 409 }
  if (issue === 'missing-current') {
    return { error: `Vælg ${year} og ${year + 1} samlet, da du endnu ikke er dækket for ${year}.`, status: 400 }
  }
  return { amountDkk, fullName, coversYears: selected.coversYears, optionLabel: selected.label, coveredThroughYear }
}

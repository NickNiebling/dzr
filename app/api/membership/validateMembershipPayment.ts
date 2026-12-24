import { readMembershipSettings } from '@/app/api/membership/membershipSettings'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { readMembershipCoverage } from './coverage'
import { manualPaymentBlocker, replaceBlocker, SUBSCRIPTIONS, type SubscriptionDoc } from '@/app/lib/membershipSubscription'
import { membershipDate, resolveMembershipOffer } from '@/app/lib/membershipOffer'

type ValidationResult =
  | { error: string; status: number }
  | { amountDkk: number; fullName: string; coversYears: number[]; optionLabel: string; coveredThroughYear: number | null }

async function checkoutBlocker(userId: string) {
  const sub = (await adminDb.collection(SUBSCRIPTIONS).doc(userId).get()).data()
  const blocker = manualPaymentBlocker(sub as SubscriptionDoc | undefined)
  if (blocker === 'subscribed') {
    return 'Du har automatisk fornyelse. Stop den først, hvis du vil betale manuelt.'
  }
  if (blocker === 'settling') return 'Et tidligere abonnement afventer stadig i MobilePay. Prøv igen om lidt.'
  return null
}

/** Use the authenticated Discord ID and saved settings. Never take coverage from the request. */
export async function validateMembershipPayment(
  userId: string,
  body: { amountDkk?: unknown; fullName?: unknown; expectedYears?: unknown; expectedRenewalYear?: unknown } | null,
  mode: 'checkout' | 'subscription',
): Promise<ValidationResult> {
  const fullName = typeof body?.fullName === 'string' ? body.fullName.trim() : ''
  const amountDkk = body?.amountDkk
  const expectedYears = body?.expectedYears
  if (!fullName) return { error: 'Full name required', status: 400 }
  if (typeof amountDkk !== 'number' || amountDkk <= 0) return { error: 'Invalid amount', status: 400 }
  const ore = Math.round(amountDkk * 100)
  if (!Number.isSafeInteger(ore) || ore / 100 !== amountDkk) {
    return { error: 'Invalid amount', status: 400 }
  }

  const settings = await readMembershipSettings()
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
  const { coveredYears, coveredThroughYear } = await readMembershipCoverage(userId)
  const { coversYears, year, firstRenewalYear } = resolveMembershipOffer(membershipDate(), settings.renewalDate, coveredYears, mode)

  // The client echoes what the member saw. Never charge for different years without a new confirmation.
  if ((mode === 'subscription' && body?.expectedRenewalYear !== firstRenewalYear) ||
      !Array.isArray(expectedYears) || expectedYears.length !== coversYears.length ||
      coversYears.some((y, index) => y !== expectedYears[index])) {
    return { error: 'Dækningen er ændret. Tjek den nye periode, før du fortsætter.', status: 409 }
  }
  if (!coversYears.length && (mode !== 'subscription' || !coveredYears.has(year))) {
    return { error: 'Du er allerede dækket for perioden.', status: 409 }
  }
  return { amountDkk, fullName, coversYears, optionLabel: coversYears.join('/'), coveredThroughYear }
}

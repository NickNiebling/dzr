import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { COLLECTIONS } from '@/app/lib/sharedConstants'
import { INITIAL_RENEWAL_DATE, isRenewalDate, membershipDate, resolveMembershipOffer } from '@/app/lib/membershipOffer'

export async function readMembershipSettings() {
  const ref = adminDb.collection(COLLECTIONS.systemSettings).doc('global')
  const membership = (await ref.get()).data()?.membership
  if (isRenewalDate(membership?.renewalDate)) return membership

  return adminDb.runTransaction(async tx => {
    const current = (await tx.get(ref)).data()?.membership ?? {}
    if (isRenewalDate(current.renewalDate)) return current
    if (current.renewalDate != null) {
      // Preserve malformed legacy data so an admin can review and correct it.
      return { ...current, renewalDate: INITIAL_RENEWAL_DATE }
    }
    tx.set(ref, { membership: { renewalDate: INITIAL_RENEWAL_DATE } }, { merge: true })
    return { ...current, renewalDate: INITIAL_RENEWAL_DATE }
  })
}

export function signupOption(renewalDate: string, now = new Date()) {
  const { coversYears } = resolveMembershipOffer(membershipDate(now), renewalDate, new Set())
  return { id: coversYears.join('-'), label: coversYears.join('/'), coversYears }
}

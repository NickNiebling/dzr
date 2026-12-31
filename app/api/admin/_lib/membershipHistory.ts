import { payingMembersById, paymentDate, type ReportingMember } from '@/app/lib/difReport'
import { SUBSCRIPTIONS, subscriptionRenewal, type SubscriptionDoc } from '@/app/lib/membershipSubscription'
import { COLLECTIONS } from '@/app/lib/sharedConstants'
import { adminDb } from '@/app/utils/firebaseAdminConfig'

export async function membershipHistory(...extraPaymentFields: string[]) {
  const [payments, memberships] = await Promise.all([
    adminDb.collection(COLLECTIONS.payments)
      .select('userId', 'discordId', 'status', 'coversYears', 'coveredThroughYear', 'paidAt', 'createdAt', ...extraPaymentFields).get(),
    adminDb.collection(COLLECTIONS.memberships).select('userId', 'lastPaymentId').get(),
  ])
  return {
    payments: payments.docs.map(doc => ({ ...doc.data(), id: doc.id })),
    memberships: memberships.docs.map(doc => ({ ...doc.data(), id: doc.id })),
  }
}

export async function membershipReport(...extraPaymentFields: string[]) {
  const [history, subscriptions] = await Promise.all([
    membershipHistory('paymentProvider', ...extraPaymentFields),
    adminDb.collection(SUBSCRIPTIONS).where('status', '==', 'active')
      .select('status', 'fullName', 'activatedAt', 'createdAt', 'amountDkk',
        'coveredThroughYear', 'charges', 'initialYears', 'initialChargeId').get(),
  ])
  const now = new Date()
  const agreements = subscriptions.docs.map(doc => ({ ...doc.data(), userId: doc.id } as SubscriptionDoc))
  return { payments: history.payments, members: reportingMembers(history, agreements, now), now }
}

export function reportingMembers(
  { payments, memberships }: Awaited<ReturnType<typeof membershipHistory>>,
  subscriptions: SubscriptionDoc[],
  now: Date,
) {
  const members = payingMembersById(payments, memberships)
  const nextYear = now.getUTCFullYear() + 1
  for (const sub of subscriptions) {
    if (sub.status !== 'active') continue
    const member: ReportingMember = members.get(sub.userId) ?? {
      id: sub.userId, name: sub.fullName, zwiftId: '', years: [], difYears: [], coverage: {},
    }
    const amountDkk = Number.isFinite(sub.amountDkk) && sub.amountDkk > 0 ? sub.amountDkk : null
    const renewal = amountDkk ? subscriptionRenewal(sub, member.years, now) : null
    const activatedYear = paymentDate(sub.activatedAt ?? sub.createdAt)?.getUTCFullYear() ?? now.getUTCFullYear()
    if (renewal?.expected && activatedYear <= nextYear) member.coverage[nextYear] ??= 'subscription_expected'
    if (!member.years.length && !member.coverage[nextYear]) continue
    member.activeSubscription = { amountDkk, activatedYear, nextChargeDate: renewal?.nextChargeDate ?? null }
    members.set(sub.userId, member)
  }
  return [...members.values()]
}

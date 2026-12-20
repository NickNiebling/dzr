import { reportRecurringError } from '@/packages/shared/recurringError'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import {
  vippsCaptureCharge,
  vippsCreateAgreement,
  vippsCreateCharge,
  vippsGetAgreement,
  vippsListCharges,
  vippsStopAgreement,
  type VippsCharge,
} from '@/app/api/membership/vippsClient'
import { syncClubMemberRole } from '@/app/utils/discordRoleSync'

/**
 * Annual membership subscriptions through the Vipps Recurring API.
 *
 * One document per member in `membership_subscriptions`, keyed by Discord user id. Vipps never
 * charges by itself: `syncSubscription` creates each year's charge (due 1 January), captures
 * reserved charges and records paid ones as ordinary `payments`, so coverage, roles and the DIF
 * report treat them like any other payment. It is idempotent and runs from the member's page
 * and from the bot's half-hourly call to /api/cron/membership-subscriptions.
 */

export const SUBSCRIPTIONS = 'membership_subscriptions'

export type SubscriptionStatus = 'pending' | 'active' | 'stopped' | 'expired'

/** Something the sync did, for the bot's report in the admin channel. */
export type SubscriptionEvent = {
  userId: string
  fullName: string
  kind: 'activated' | 'stopped' | 'expired' | 'chargeCreated' | 'paid' | 'captureFailed' | 'chargeFailed'
  year?: number
  amountDkk?: number
  due?: string
}

type ChargeRecord = { years: number[]; due?: string; status?: string; granted?: boolean; failureReason?: string | null }

export type SubscriptionDoc = {
  userId: string
  fullName: string
  userEmail: string
  amountDkk: number
  agreementId: string
  status: SubscriptionStatus
  /** Coverage the member already had when subscribing; charges continue after it. */
  coveredThroughYear: number | null
  /** Years the first payment covers, in case Vipps did not return its charge id. */
  initialYears?: number[]
  charges: Record<string, ChargeRecord>
  createdAt: string
  updatedAt: string
  activatedAt?: string | null
  stoppedAt?: string | null
  /** Stopped by the member before approving; Vipps only stops active agreements, so the sync finishes it. */
  stopRequested?: boolean
}

// Charges are created this many days before 1 January. Vipps shows a charge 35 days ahead and
// needs it at least one day before it is due.
const CREATE_DAYS_AHEAD = 31
const PAID = new Set(['RESERVED', 'CHARGED', 'PARTIALLY_CAPTURED'])
const DAY = 24 * 60 * 60 * 1000

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

const SETTLED_UNPAID = new Set(['FAILED', 'CANCELLED'])

/**
 * The year the next charge pays for: the year after everything paid or still being charged.
 * A failed or cancelled charge does not count, so its year is charged again.
 */
export function nextChargeYear(sub: Pick<SubscriptionDoc, 'coveredThroughYear' | 'charges'>, now = new Date()): number {
  let last = sub.coveredThroughYear ?? now.getUTCFullYear() - 1
  for (const charge of Object.values(sub.charges || {})) {
    if (!charge.granted && SETTLED_UNPAID.has(String(charge.status))) continue
    for (const year of charge.years || []) if (year > last) last = year
  }
  return last + 1
}

/** When to charge for `year`, or null when it is too early to create the charge. */
export function chargePlan(year: number, now = new Date()): { due: string } | null {
  const due = Date.UTC(year, 0, 1)
  if (now.getTime() < due - CREATE_DAYS_AHEAD * DAY) return null
  // A missed run in January still charges, as soon as Vipps allows.
  if (now.getTime() >= due - DAY) return { due: isoDate(new Date(now.getTime() + DAY)) }
  return { due: isoDate(new Date(due)) }
}

function chargeYears(sub: SubscriptionDoc, charge: VippsCharge): number[] {
  const known = sub.charges?.[charge.id]?.years
  if (known?.length) return known
  // The first payment is dated at signup, which can be the year before the one it pays for.
  if (String(charge.type || '').toUpperCase() === 'INITIAL' && sub.initialYears?.length) return sub.initialYears
  const year = Number(String(charge.due || '').slice(0, 4))
  return Number.isInteger(year) ? [year] : []
}

async function grantCharge(sub: SubscriptionDoc, charge: VippsCharge, years: number[]) {
  const paidAt = new Date().toISOString()
  const paymentId = `recurring_${charge.id}`
  const coveredThroughYear = Math.max(...years)
  await adminDb.collection('payments').doc(paymentId).set({
    userId: sub.userId,
    userEmail: sub.userEmail,
    fullName: sub.fullName,
    amountDkk: Number(charge.amount || 0) / 100,
    currency: 'DKK',
    paymentProvider: 'vipps-recurring',
    recurring: { agreementId: sub.agreementId, chargeId: charge.id, chargeStatus: charge.status || null },
    status: 'succeeded',
    paidAt,
    coversYears: years,
    coveredThroughYear,
    createdAt: paidAt,
    updatedAt: paidAt,
  }, { merge: true })

  const membershipRef = adminDb.collection('memberships').doc(sub.userId)
  const existing = (await membershipRef.get()).data() || {}
  const through = Math.max(coveredThroughYear, Number(existing.coveredThroughYear) || 0)
  await membershipRef.set({
    userId: sub.userId,
    fullName: sub.fullName || existing.fullName || null,
    currentStatus: 'club',
    coveredThroughYear: through,
    lastPaymentId: paymentId,
    updatedAt: paidAt,
  }, { merge: true })

  const { ensureDefaultCoachProfile } = await import('@/app/lib/ensureCoachProfile')
  await ensureDefaultCoachProfile(sub.userId)
  const roleSync = await syncClubMemberRole({ userId: sub.userId, coveredThroughYear: through, source: 'membership-subscription' })
  await adminDb.collection('payments').doc(paymentId).set({ roleSync }, { merge: true })
}

/** Bring one member's subscription up to date with Vipps. Safe to run any number of times. */
export async function syncSubscription(userId: string, now = new Date(), events: SubscriptionEvent[] = []): Promise<SubscriptionDoc | null> {
  const ref = adminDb.collection(SUBSCRIPTIONS).doc(userId)
  const snap = await ref.get()
  if (!snap.exists) return null
  const sub = { ...(snap.data() as SubscriptionDoc), charges: { ...((snap.data() as SubscriptionDoc).charges || {}) } }
  if (sub.status === 'expired') return sub
  const note = (event: Omit<SubscriptionEvent, 'userId' | 'fullName'>) => events.push({ userId: sub.userId, fullName: sub.fullName, ...event })

  const agreement = await vippsGetAgreement(sub.agreementId)
  let status = String(agreement.status || '').toLowerCase() as SubscriptionStatus
  if (sub.stopRequested) {
    // Approved after the member stopped it: stop it now. Still pending: keep it stopped here.
    if (status === 'active') {
      await vippsStopAgreement(sub.agreementId)
      status = 'stopped'
    }
    if (status === 'pending') status = 'stopped'
    else sub.stopRequested = false
  }
  if (status && status !== sub.status) {
    sub.status = status
    if (status === 'active' && !sub.activatedAt) sub.activatedAt = now.toISOString()
    if (status === 'stopped' && !sub.stoppedAt) sub.stoppedAt = now.toISOString()
    if (status === 'active' || status === 'stopped' || status === 'expired') note({ kind: status === 'active' ? 'activated' : status, amountDkk: sub.amountDkk })
  }

  if (sub.status === 'active' || sub.status === 'stopped') {
    const listed = await vippsListCharges(sub.agreementId)
    if (sub.status === 'stopped') {
      const ids = new Set(listed.map(c => c.id))
      for (const [id, record] of Object.entries(sub.charges)) {
        if (!ids.has(id) && !record.granted && !SETTLED_UNPAID.has(String(record.status))) sub.charges[id] = { ...record, status: 'CANCELLED' }
      }
    }
    for (const charge of listed) {
      const years = chargeYears(sub, charge)
      const record: ChargeRecord = { ...sub.charges[charge.id], years, status: charge.status }
      if (charge.due && charge.type !== 'INITIAL') record.due = charge.due
      // Reserved counts as paid. Capture it so the money is not left waiting in the portal.
      if (charge.status === 'RESERVED') {
        try {
          await vippsCaptureCharge(sub.agreementId, charge.id, Number(charge.amount || 0))
          record.status = 'CHARGED'
        } catch {
          reportRecurringError('vipps.recurringCapture', 'Vipps subscription capture failed')
          if (!sub.charges[charge.id]?.granted) note({ kind: 'captureFailed', year: years[0], amountDkk: Number(charge.amount || 0) / 100 })
        }
      }
      if (PAID.has(String(charge.status)) && !record.granted && years.length) {
        await grantCharge(sub, charge, years)
        record.granted = true
        note({ kind: 'paid', year: Math.max(...years), amountDkk: Number(charge.amount || 0) / 100 })
      }
      if (charge.status === 'FAILED' && sub.charges[charge.id]?.status !== 'FAILED') {
        record.failureReason = charge.failureReason || null
        reportRecurringError('subscription.chargeFailed', 'Membership subscription charge failed')
        note({ kind: 'chargeFailed', year: years[0], amountDkk: Number(charge.amount || 0) / 100 })
      }
      sub.charges[charge.id] = record
    }
  }

  if (sub.status === 'active') {
    // Years paid another way (one-time checkout, admin) are not charged again.
    const membership = (await adminDb.collection('memberships').doc(userId).get()).data() || {}
    const covered = Number(membership.coveredThroughYear)
    if (Number.isInteger(covered) && covered > (sub.coveredThroughYear ?? 0)) sub.coveredThroughYear = covered
    const year = nextChargeYear(sub, now)
    const plan = chargePlan(year, now)
    if (plan) {
      const attempt = Object.values(sub.charges).filter(c => !c.granted && SETTLED_UNPAID.has(String(c.status)) && (c.years || []).includes(year)).length
      const { chargeId } = await vippsCreateCharge(sub.agreementId, {
        amountOre: Math.round(sub.amountDkk * 100),
        description: `DZR Membership ${year}`,
        due: plan.due,
        year,
        attempt,
      })
      // Never overwrite a known charge, so a replayed answer cannot turn a failed charge back into pending.
      if (chargeId && !sub.charges[chargeId]) sub.charges[chargeId] = { years: [year], status: 'PENDING', due: plan.due }
      note({ kind: 'chargeCreated', year, amountDkk: sub.amountDkk, due: plan.due })
    }
  }

  sub.updatedAt = now.toISOString()
  await ref.set(sub, { merge: true })
  return sub
}

/**
 * Sync every subscription that can still change. Errors in one never stop the others.
 * Least recently synced first, and only for `budgetMs`, so a run that cannot finish is picked
 * up by the next one instead of timing out on the same subscriptions every time.
 */
export async function syncAllSubscriptions(now = new Date(), budgetMs = 40_000) {
  const started = Date.now()
  const events: SubscriptionEvent[] = []
  const snap = await adminDb.collection(SUBSCRIPTIONS).where('status', 'in', ['pending', 'active', 'stopped']).get()
  let synced = 0
  let failed = 0
  let remaining = 0
  const docs = snap.docs
    .filter((doc) => {
      const data = doc.data() as SubscriptionDoc
      // A stopped agreement only needs checking until its last charge settles.
      return !(data.status === 'stopped' && !data.stopRequested && Object.values(data.charges || {}).every(c => c.granted || SETTLED_UNPAID.has(String(c.status))))
    })
    .sort((a, b) => String((a.data() as SubscriptionDoc).updatedAt || '').localeCompare(String((b.data() as SubscriptionDoc).updatedAt || '')))
  for (const doc of docs) {
    if (Date.now() - started > budgetMs) {
      remaining++
      continue
    }
    try {
      await syncSubscription(doc.id, now, events)
      synced++
    } catch {
      failed++
      reportRecurringError('subscription.sync', 'Membership subscription sync failed')
    }
  }
  return { synced, failed, remaining, events }
}

/**
 * Why a new subscription cannot replace the member's current one yet, or null if it can.
 * Replacing the document would orphan the old agreement, so it must be settled first: Vipps
 * expires an unapproved agreement on its own after a short while.
 */
export async function replaceBlocker(userId: string, now = new Date()): Promise<string | null> {
  const sub = await syncSubscription(userId, now)
  if (!sub || sub.status === 'expired') return null
  if (sub.status === 'active') return 'Du har allerede et aktivt abonnement'
  if (sub.status === 'pending' || sub.stopRequested) return 'Et tidligere abonnement afventer stadig i MobilePay. Prøv igen om lidt.'
  const unsettled = Object.values(sub.charges || {}).some(c => !c.granted && !SETTLED_UNPAID.has(String(c.status)))
  return unsettled ? 'Et tidligere abonnement har en betaling, der ikke er afsluttet. Prøv igen om lidt.' : null
}

export async function createSubscription(input: {
  userId: string
  fullName: string
  userEmail: string
  amountDkk: number
  coveredThroughYear: number | null
  /** Years the first payment covers; empty when the member is already covered. */
  initialYears: number[]
  initialLabel: string
  siteUrl: string
}): Promise<{ url: string }> {
  const amountOre = Math.round(input.amountDkk * 100)
  const pageUrl = `${input.siteUrl}/members-zone/my-pages?tab=1`
  const agreement = await vippsCreateAgreement({
    amountOre,
    productName: 'DZR Membership',
    merchantRedirectUrl: `${pageUrl}&subscription=return`,
    merchantAgreementUrl: pageUrl,
    initialCharge: input.initialYears.length
      ? { amountOre, description: `DZR Membership ${input.initialLabel}` }
      : undefined,
  })
  const now = new Date().toISOString()
  const doc: SubscriptionDoc = {
    userId: input.userId,
    fullName: input.fullName,
    userEmail: input.userEmail,
    amountDkk: input.amountDkk,
    agreementId: agreement.agreementId,
    status: 'pending',
    coveredThroughYear: input.coveredThroughYear,
    initialYears: input.initialYears,
    charges: agreement.chargeId && input.initialYears.length
      ? { [agreement.chargeId]: { years: input.initialYears, status: 'PENDING' } }
      : {},
    createdAt: now,
    updatedAt: now,
  }
  await adminDb.collection(SUBSCRIPTIONS).doc(input.userId).set(doc)
  return { url: agreement.vippsConfirmationUrl }
}

export async function stopSubscription(userId: string): Promise<void> {
  const ref = adminDb.collection(SUBSCRIPTIONS).doc(userId)
  const sub = (await ref.get()).data() as SubscriptionDoc | undefined
  if (!sub || sub.status === 'stopped' || sub.status === 'expired') return
  // Vipps can only stop an active agreement; a pending one is stopped by the sync if approved later.
  // One already stopped or expired in Vipps (e.g. in the app) just needs recording.
  const agreement = await vippsGetAgreement(sub.agreementId)
  const vippsStatus = String(agreement.status || '').toUpperCase()
  if (vippsStatus === 'ACTIVE') await vippsStopAgreement(sub.agreementId)
  const now = new Date().toISOString()
  const status: SubscriptionStatus = vippsStatus === 'EXPIRED' ? 'expired' : 'stopped'
  await ref.set({ status, stoppedAt: now, updatedAt: now, stopRequested: vippsStatus === 'PENDING' }, { merge: true })
}

/** What the member's page shows. */
export function describeSubscription(sub: SubscriptionDoc | null, now = new Date()) {
  if (!sub || sub.status === 'expired') return null
  // A scheduled January charge is still the next debit the member will see.
  const scheduled = Object.values(sub.charges ?? {})
    .filter(c => c.due && !c.granted && ['PENDING', 'DUE', 'PROCESSING'].includes(String(c.status)))
    .sort((a, b) => String(a.due).localeCompare(String(b.due)))[0]
  const year = scheduled?.years[0] ?? nextChargeYear(sub, now)
  return {
    status: sub.status,
    amountDkk: sub.amountDkk,
    nextChargeYear: sub.status === 'active' ? year : null,
    nextChargeDate: sub.status === 'active' ? scheduled?.due ?? `${year}-01-01` : null,
  }
}

/** One row of the admin overview. */
export function subscriptionAdminRow(sub: SubscriptionDoc, now = new Date()) {
  const charges = Object.values(sub.charges || {})
  const paidYears = charges.filter(c => c.granted).flatMap(c => c.years)
  const failed = charges.filter(c => c.status === 'FAILED').flatMap(c => c.years)
  const upcoming = charges.filter(c => !c.granted && ['PENDING', 'DUE', 'PROCESSING'].includes(String(c.status))).flatMap(c => c.years)
  return {
    userId: sub.userId,
    fullName: sub.fullName,
    status: sub.status,
    amountDkk: sub.amountDkk,
    createdAt: sub.createdAt,
    activatedAt: sub.activatedAt ?? null,
    stoppedAt: sub.stoppedAt ?? null,
    lastPaidYear: paidYears.length ? Math.max(...paidYears) : null,
    failedYears: failed.sort(),
    chargeCreatedFor: upcoming.length ? Math.max(...upcoming) : null,
    nextChargeYear: sub.status === 'active' ? nextChargeYear(sub, now) : null,
  }
}

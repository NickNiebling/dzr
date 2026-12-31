import type { Transaction } from 'firebase-admin/firestore'
import { readMembershipCoverage } from '@/app/api/membership/coverage'
import { syncPaidMembership } from '@/app/api/membership/syncPaidMembership'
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
  onboarding?: { sessionId: string; attribution: Record<string, string> }
  /** Private approval link, only used while this agreement is pending. */
  confirmationUrl?: string | null
  /** Replaced drafts can still be approved in an old tab. Never charge them. */
  supersededAgreementIds?: string[]
  status: SubscriptionStatus
  /** Coverage the member already had when subscribing; charges continue after it. */
  coveredThroughYear: number | null
  initialChargeId?: string | null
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

function approvalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null
  return new URL(value).protocol === 'https:' ? value : null
}

function agreementStatus(value: unknown): SubscriptionStatus {
  const status = String(value).toLowerCase()
  if (status === 'pending' || status === 'active' || status === 'stopped' || status === 'expired') return status
  throw new Error('Invalid MobilePay agreement status')
}

// Vipps only accepts STOPPED for active agreements. Stopping also releases any
// initial RESERVE_CAPTURE reservation. Never run the normal charge sync on old drafts.
async function syncSupersededAgreements(sub: SubscriptionDoc) {
  const pending: string[] = []
  for (const id of sub.supersededAgreementIds ?? []) {
    try {
      const status = agreementStatus((await vippsGetAgreement(id)).status)
      if (status === 'active') await vippsStopAgreement(id)
      else if (status === 'pending') pending.push(id)
    } catch {
      reportRecurringError('subscription.superseded', 'Could not stop a replaced MobilePay agreement')
      pending.push(id)
    }
  }
  sub.supersededAgreementIds = pending
}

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

// The first payment can cover two years. Annual charges must never stand in
// for it, even when the provider omits the charge ID during agreement setup.
export function initialPayment(sub: SubscriptionDoc) {
  if (!sub.initialYears?.length) return null
  // Leave legacy member agreements on their existing yearly schedule.
  if (sub.initialChargeId === undefined) return null
  const id = sub.initialChargeId
  const record = id ? sub.charges[id] : undefined
  const paidId = record?.granted ? id : undefined
  const failed = SETTLED_UNPAID.has(String(record?.status))
  return { paidId, status: paidId ? 'paid' : failed ? 'failed' : 'pending' } as const
}

async function grantCharge(sub: SubscriptionDoc, charge: VippsCharge, years: number[]) {
  const paidAt = new Date().toISOString()
  const paymentId = `recurring_${charge.id}`
  const coveredThroughYear = Math.max(...years)
  await adminDb.collection('payments').doc(paymentId).set({
    ...(sub.onboarding && charge.id === sub.initialChargeId && {
      onboardingSessionId: sub.onboarding.sessionId,
      onboardingFlow: true,
      attribution: sub.onboarding.attribution,
    }),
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

  const roleSync = await syncPaidMembership(sub.userId, sub.fullName, 'membership-subscription')
  await adminDb.collection('payments').doc(paymentId).set({ roleSync }, { merge: true })
}

/** Bring one member's subscription up to date with Vipps. Safe to run any number of times. */
export async function syncSubscription(userId: string, now = new Date(), events: SubscriptionEvent[] = []): Promise<SubscriptionDoc | null> {
  const ref = adminDb.collection(SUBSCRIPTIONS).doc(userId)
  const snap = await ref.get()
  if (!snap.exists) return null
  const original = snap.data() as SubscriptionDoc
  const sub = { ...original, charges: { ...original.charges } }
  if (sub.supersededAgreementIds?.length) {
    await syncSupersededAgreements(sub)
    if (sub.status === 'expired') {
      await ref.update({ supersededAgreementIds: sub.supersededAgreementIds, updatedAt: now.toISOString() }, { lastUpdateTime: snap.updateTime })
    }
  }
  if (sub.status === 'expired') return sub
  const note = (event: Omit<SubscriptionEvent, 'userId' | 'fullName'>) => events.push({ userId: sub.userId, fullName: sub.fullName, ...event })

  const agreement = await vippsGetAgreement(sub.agreementId)
  let status = agreementStatus(agreement.status)
  if (sub.stopRequested) {
    // Approved after the member stopped it: stop it now. Still pending: keep it stopped here.
    if (status === 'active') {
      await vippsStopAgreement(sub.agreementId)
      status = 'stopped'
    }
    if (status === 'pending') status = 'stopped'
    else sub.stopRequested = false
  }
  if (status !== sub.status) {
    sub.status = status
    if (status === 'active' && !sub.activatedAt) sub.activatedAt = now.toISOString()
    if (status === 'stopped' && !sub.stoppedAt) sub.stoppedAt = now.toISOString()
    if (status === 'active' || status === 'stopped' || status === 'expired') note({ kind: status === 'active' ? 'activated' : status, amountDkk: sub.amountDkk })
  }

  sub.confirmationUrl = sub.status === 'pending'
    ? approvalUrl(agreement.vippsConfirmationUrl) ?? approvalUrl(sub.confirmationUrl)
    : null

  let version = snap.updateTime
  if (sub.status === 'active' || (sub.status === 'stopped' && !sub.stopRequested)) {
    // A GET or cron run may still be in flight when the member stops and retries.
    // Claim a new approval before capturing anything, only if this draft is still current.
    if (original.status === 'pending' || original.stopRequested) {
      const result = await ref.update(sub, { lastUpdateTime: version })
      version = result.writeTime
    }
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
      if (sub.initialChargeId !== undefined && String(charge.type).toUpperCase() === 'INITIAL') {
        sub.initialChargeId = charge.id
      }
      if (charge.due && charge.type !== 'INITIAL' && charge.id !== sub.initialChargeId) record.due = charge.due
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

  // A missing or declined initial payment must not trigger a scheduled
  // debit for a different period while the rider is trying to recover.
  const initial = initialPayment(sub)
  if (sub.status === 'active' && (!initial || initial.paidId)) {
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
  await ref.update(sub, { lastUpdateTime: version })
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
  const snap = await adminDb.collection(SUBSCRIPTIONS).where('status', 'in', ['pending', 'active', 'stopped', 'expired']).get()
  let synced = 0
  let failed = 0
  let remaining = 0
  const docs = snap.docs
    .filter((doc) => {
      const data = doc.data() as SubscriptionDoc
      if (data.supersededAgreementIds?.length) return true
      if (data.status === 'expired') return false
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

// Manual checkout and gift redemption must wait for outstanding debits,
// including a stopped draft which can still be approved in MobilePay.
export function manualPaymentBlocker(sub?: SubscriptionDoc): 'subscribed' | 'settling' | null {
  if (sub?.status === 'active' || sub?.status === 'pending') return 'subscribed'
  if (sub?.stopRequested || replacementError(sub)) return 'settling'
  return null
}

function replacementError(sub: SubscriptionDoc | null | undefined): string | null {
  if (!sub || sub.status === 'expired') return null
  if (sub.status === 'active') return 'Du har allerede et aktivt abonnement'
  if (sub.status === 'pending') return 'Din tilmelding afventer godkendelse. Fortsæt i MobilePay, eller stop tilmeldingen først.'
  const unsettled = Object.values(sub.charges || {}).filter(c => !c.granted && !SETTLED_UNPAID.has(String(c.status)))
  // The initial charge ID returned at creation is a placeholder until approval.
  const [initial] = unsettled
  if (sub.stopRequested && !sub.activatedAt && unsettled.length === 1 && initial.status === 'PENDING' &&
      !initial.due && sub.initialYears?.length && initial.years.length === sub.initialYears.length &&
      sub.initialYears.every((year, index) => year === initial.years[index])) return null
  return unsettled.length ? 'Et tidligere abonnement har en betaling, der ikke er afsluttet. Prøv igen om lidt.' : null
}

export async function replaceBlocker(userId: string, now = new Date()): Promise<string | null> {
  try {
    return replacementError(await syncSubscription(userId, now))
  } catch (error) {
    // Firestore FAILED_PRECONDITION: another tab changed the document during sync.
    // Return a conflict so the form reloads the winning agreement.
    if (error instanceof Error && 'code' in error && error.code === 9) {
      return 'Din tilmelding er ændret. Tjek den aktuelle status, før du fortsætter.'
    }
    throw error
  }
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
  onboarding?: SubscriptionDoc['onboarding']
  siteUrl: string
}): Promise<{ url: string } | { error: string }> {
  const amountOre = Math.round(input.amountDkk * 100)
  const pageUrl = `${input.siteUrl}/members-zone/my-pages?tab=1`
  const agreement = await vippsCreateAgreement({
    amountOre,
    productName: 'DZR Membership',
    merchantRedirectUrl: input.onboarding ? `${input.siteUrl}/join/payment?subscription=return` : `${pageUrl}&subscription=return`,
    merchantAgreementUrl: pageUrl,
    initialCharge: input.initialYears.length
      ? { amountOre, description: `DZR Membership ${input.initialLabel}` }
      : undefined,
  })
  const url = approvalUrl(agreement.vippsConfirmationUrl)
  if (!agreement.agreementId) throw new Error('Missing MobilePay agreement ID')
  const now = new Date().toISOString()
  const doc: SubscriptionDoc = {
    ...(input.onboarding && { onboarding: input.onboarding }),
    userId: input.userId,
    fullName: input.fullName,
    userEmail: input.userEmail,
    amountDkk: input.amountDkk,
    agreementId: agreement.agreementId,
    confirmationUrl: url,
    status: 'pending',
    coveredThroughYear: input.coveredThroughYear,
    initialYears: input.initialYears,
    initialChargeId: agreement.chargeId ?? null,
    charges: agreement.chargeId && input.initialYears.length
      ? { [agreement.chargeId]: { years: input.initialYears, status: 'PENDING' } }
      : {},
    createdAt: now,
    updatedAt: now,
  }
  const ref = adminDb.collection(SUBSCRIPTIONS).doc(input.userId)
  // Never publish a rejected draft or process its reservation. An expired
  // placeholder is invisible to riders but cron still visits its cleanup list.
  function trackUnused(tx: Transaction, current?: SubscriptionDoc) {
    const ids = current?.supersededAgreementIds ?? []
    if (current?.agreementId === doc.agreementId || ids.includes(doc.agreementId)) return
    const supersededAgreementIds = [...ids, doc.agreementId]
    if (current) {
      tx.update(ref, { supersededAgreementIds })
    } else {
      tx.set(ref, {
        userId: input.userId, status: 'expired', charges: {}, supersededAgreementIds,
        createdAt: now, updatedAt: now,
      })
    }
  }

  const result = await adminDb.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() as SubscriptionDoc | undefined
    if (!url) {
      trackUnused(tx, current)
      return null
    }

    // Another tab may have started or paid while Vipps was creating this draft.
    const conflict = replacementError(current)
    let changed = Object.values(current?.charges ?? {}).some(c => c.granted && c.years.some(year => input.initialYears.includes(year)))
    if (!conflict && !changed && input.initialYears.length) {
      const { coveredYears, coveredThroughYear } = await readMembershipCoverage(input.userId, tx)
      changed = coveredThroughYear !== input.coveredThroughYear || input.initialYears.some(year => coveredYears.has(year))
    }
    if (conflict || changed) {
      trackUnused(tx, current)
      return { error: conflict ?? 'Dækningen er ændret. Tjek den nye periode, før du fortsætter.' }
    }

    const supersededAgreementIds = [...(current?.supersededAgreementIds ?? [])]
    if (current?.stopRequested) supersededAgreementIds.push(current.agreementId)
    tx.set(ref, { ...doc, supersededAgreementIds })
    return { url }
  }).catch(async error => {
    // The transaction may have failed after Vipps issued an ID. Re-read in
    // case the commit succeeded but its acknowledgement was lost.
    await adminDb.runTransaction(async tx => {
      trackUnused(tx, (await tx.get(ref)).data() as SubscriptionDoc | undefined)
    }).catch(() => reportRecurringError('subscription.cleanup', 'Could not track an unused MobilePay agreement'))
    throw error
  })
  if (!result) throw new Error('Missing MobilePay approval URL')
  return result
}

export async function stopSubscription(userId: string, expectedCreatedAt?: string): Promise<void | 'changed'> {
  const ref = adminDb.collection(SUBSCRIPTIONS).doc(userId)
  const sub = (await ref.get()).data() as SubscriptionDoc | undefined
  if (!sub || sub.status === 'stopped' || sub.status === 'expired') return
  // The rider may have replaced this agreement in another tab.
  if (expectedCreatedAt && sub.createdAt !== expectedCreatedAt) return 'changed'
  // Vipps can only stop an active agreement; a pending one is stopped by the sync if approved later.
  // One already stopped or expired in Vipps (e.g. in the app) just needs recording.
  const vippsStatus = agreementStatus((await vippsGetAgreement(sub.agreementId)).status)
  if (vippsStatus === 'active') await vippsStopAgreement(sub.agreementId)
  const now = new Date().toISOString()
  const status: SubscriptionStatus = vippsStatus === 'expired' ? 'expired' : 'stopped'
  await adminDb.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() as SubscriptionDoc | undefined
    if (current?.agreementId !== sub.agreementId || current.status === 'stopped' || current.status === 'expired') return
    tx.update(ref, { status, stoppedAt: now, updatedAt: now, stopRequested: vippsStatus === 'pending', confirmationUrl: null })
  })
}

/** What the member's page shows. */
export function describeSubscription(sub: SubscriptionDoc | null, now = new Date()) {
  if (!sub || sub.status === 'expired') return null
  const initial = initialPayment(sub)
  const showNext = sub.status === 'active' && (!initial || initial.paidId)
  // A scheduled January charge is still the next debit the member will see.
  const scheduled = Object.values(sub.charges ?? {})
    .filter(c => c.due && !c.granted && ['PENDING', 'DUE', 'PROCESSING'].includes(String(c.status)))
    .sort((a, b) => String(a.due).localeCompare(String(b.due)))[0]
  const year = scheduled?.years[0] ?? nextChargeYear(sub, now)
  return {
    status: sub.status,
    createdAt: sub.createdAt,
    initialPayment: initial?.status ?? null,
    stopRequested: Boolean(sub.stopRequested),
    unsettled: sub.status === 'stopped' && Boolean(replacementError(sub)),
    confirmationUrl: sub.status === 'pending' && !sub.stopRequested ? approvalUrl(sub.confirmationUrl) : null,
    amountDkk: sub.amountDkk,
    nextChargeYear: showNext ? year : null,
    nextChargeDate: showNext ? scheduled?.due ?? `${year}-01-01` : null,
  }
}

/** Read-only projection. A payment can reach Firestore before the agreement is updated. */
export function subscriptionRenewal(sub: SubscriptionDoc, paidYears: number[], now: Date) {
  if (sub.status !== 'active') return null
  const charges = { ...sub.charges }
  const initial = initialPayment({ ...sub, charges })
  if (initial && !initial.paidId) return null

  const coveredThroughYear = Math.max(sub.coveredThroughYear ?? 0, ...paidYears) || null
  // Recover missing annual years from the due date just as the provider sync does.
  for (const [id, charge] of Object.entries(charges)) {
    if (!charge?.years?.length) charges[id] = { ...charge, years: chargeYears(sub, { id, due: charge?.due }) }
  }
  const year = nextChargeYear({ coveredThroughYear, charges }, now)
  const nextYear = now.getUTCFullYear() + 1
  let nextChargeDate = chargePlan(year, now)?.due ?? `${year}-01-01`
  let expected = year === nextYear

  // nextChargeYear skips debits already scheduled, even if they have not settled.
  for (const charge of Object.values(charges)) {
    if (charge.granted || SETTLED_UNPAID.has(String(charge.status))) continue
    const [scheduledYear] = charge.years
    if (!scheduledYear || scheduledYear <= (sub.coveredThroughYear ?? 0) || paidYears.includes(scheduledYear)) continue
    const due = charge.due ?? `${scheduledYear}-01-01`
    if (due < nextChargeDate) nextChargeDate = due
    if (scheduledYear === nextYear && due.startsWith(`${nextYear}-`)) expected = true
  }
  return { nextChargeDate, expected }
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

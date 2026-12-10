import * as Sentry from '@sentry/nextjs'
import type { CollectionReference } from 'firebase-admin/firestore'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { buildDifReport, getDifEligibility, mergeMemberDemographics, normalizeAgeBand, normalizeGender, type MemberDemographics } from '@/app/lib/difReport'
import type { DifRefreshResult, DifReport } from '@/app/lib/difReportRefresh'
import { COLLECTIONS } from '@/app/lib/sharedConstants'
import { admin, adminDb } from '@/app/utils/firebaseAdminConfig'
import { fetchRiderDemographics } from '@/app/utils/fetchZPdata'

const users = adminDb.collection(COLLECTIONS.users)
const demographics = adminDb.collection('member_demographics')
const refreshState = demographics.doc('_refresh')
const READ_BATCH_SIZE = 200

type StoredDemographics = MemberDemographics & {
  previousAccounts?: Record<string, MemberDemographics>
}

function parseZwiftId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const raw = String(value).trim()
  const id = Number(raw)
  return /^\d+$/.test(raw) && Number.isSafeInteger(id) && id > 0 ? String(id) : null
}

async function readById<T>(collection: CollectionReference, ids: string[], fieldMask: string[]) {
  const records = new Map<string, T>()
  for (let offset = 0; offset < ids.length; offset += READ_BATCH_SIZE) {
    const refs = ids.slice(offset, offset + READ_BATCH_SIZE).map((id) => collection.doc(id))
    const docs = await adminDb.getAll(...refs, { fieldMask })
    for (const doc of docs) {
      if (doc.exists) records.set(doc.id, doc.data() as T)
    }
  }
  return records
}

function userProfiles(ids: string[]) {
  return readById<{ zwiftId?: unknown }>(users, ids, ['zwiftId'])
}

function matchingAccount(stored: StoredDemographics | undefined, zwiftId: string | null) {
  if (!stored || !zwiftId) return undefined
  return stored.zwiftId === zwiftId ? stored : stored.previousAccounts?.[zwiftId]
}

async function writeDemographics(
  linked: { discordId: string; zwiftId: string }[],
  riders: Awaited<ReturnType<typeof fetchRiderDemographics>>['riders'],
  companion: Map<string, { gender?: unknown }>,
  diagnostics: DifRefreshResult['diagnostics'],
) {
  const observedAt = new Date().toISOString()
  diagnostics.recordsWritten = 0
  diagnostics.recordsUnchanged = 0
  diagnostics.recordsSkipped = 0

  // Read and merge in a transaction so concurrent refreshes preserve each observation.
  for (let offset = 0; offset < linked.length; offset += READ_BATCH_SIZE) {
    const batch = linked.slice(offset, offset + READ_BATCH_SIZE)
    const counts = await adminDb.runTransaction(async (tx) => {
      const currentLinks = await tx.getAll(...batch.map(({ discordId }) => users.doc(discordId)), { fieldMask: ['zwiftId'] })
      const docRefs = batch.map(({ discordId }) => demographics.doc(discordId))
      const records = await tx.getAll(...docRefs)
      const counts = { written: 0, unchanged: 0, skipped: 0 }

      for (const [index, { zwiftId }] of batch.entries()) {
        if (parseZwiftId(currentLinks[index].data()?.zwiftId) !== zwiftId) {
          counts.skipped++
          continue
        }
        const stored = records[index].data() as StoredDemographics | undefined
        const rider = riders.get(Number(zwiftId))
        const updated = mergeMemberDemographics(matchingAccount(stored, zwiftId), {
          zwiftId,
          gender: rider?.gender,
          age: rider?.age,
          companionGender: companion.get(zwiftId)?.gender,
          observedAt: rider?.observedAt ?? observedAt,
          // ZwiftRacing does not date the last recorded age band in its batch response.
          sourceAsOf: null,
        })
        if (updated === stored) {
          counts.unchanged++
          continue
        }
        if (!stored && !updated.gender && !updated.ageHistory.length) {
          counts.skipped++
          continue
        }

        const previousAccounts = { ...stored?.previousAccounts }
        if (stored && stored.zwiftId !== zwiftId) {
          const { previousAccounts: _archive, ...oldAccount } = stored
          previousAccounts[oldAccount.zwiftId] = oldAccount
          delete previousAccounts[zwiftId]
        }
        tx.set(docRefs[index], Object.keys(previousAccounts).length ? { ...updated, previousAccounts } : updated)
        counts.written++
      }
      return counts
    })
    diagnostics.recordsWritten += counts.written
    diagnostics.recordsUnchanged += counts.unchanged
    diagnostics.recordsSkipped += counts.skipped
  }
}

async function handleReport(req: Request, refresh: boolean) {
  const diagnostics: DifRefreshResult['diagnostics'] = {}
  let report: DifReport | undefined
  let step = 'Admin authorization'
  const reply = (data: DifReport | DifRefreshResult | { error: string }, status = 200) =>
    NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
  const failed = (issue: NonNullable<DifRefreshResult['issue']>, status: number) => {
    // Keep exception text and context limited to fixed reasons and aggregate counts.
    Sentry.captureException(new Error('DIF membership refresh failed'), {
      fingerprint: ['dif-membership-refresh', issue.step, issue.reason],
      tags: { feature: 'dif-membership-report' },
      extra: { ...issue, diagnostics },
    })
    return reply({ status: 'failed', report, diagnostics, issue }, status)
  }

  try {
    const auth = await requireAdmin(req)
    if (auth.error) return auth.error

    const now = new Date()
    const currentYear = now.getUTCFullYear()
    const year = Number(new URL(req.url).searchParams.get('year') ?? currentYear)
    if (!Number.isInteger(year) || year < 2000 || year > currentYear) {
      return reply({ error: 'Invalid reporting year' }, 400)
    }

    step = 'Membership eligibility'
    const [payments, memberships] = await Promise.all([
      adminDb.collection(COLLECTIONS.payments)
        .select('userId', 'discordId', 'status', 'coversYears', 'coveredThroughYear', 'paidAt', 'createdAt').get(),
      adminDb.collection(COLLECTIONS.memberships).select('userId', 'lastPaymentId').get(),
    ])
    const { eligibleIds, reportingYears } = getDifEligibility(
      payments.docs.map((doc) => ({ ...doc.data(), id: doc.id })),
      memberships.docs.map((doc) => ({ ...doc.data(), id: doc.id })),
      year,
      now,
    )
    const ids = eligibleIds.filter((id) => id !== refreshState.id)
    let inputFailure: { step: string; reason: string; status: number } | undefined
    let missingRiders = false
    if (refresh) {
      diagnostics.eligible = ids.length
      step = 'Linked Zwift profiles'
      const profiles = await userProfiles(ids)
      const linked = [...profiles].flatMap(([discordId, profile]) => {
        const zwiftId = parseZwiftId(profile.zwiftId)
        return zwiftId ? [{ discordId, zwiftId }] : []
      })
      diagnostics.profilesFound = profiles.size
      diagnostics.linkedMembers = linked.length

      if (ids.length > 0 && linked.length === 0) {
        inputFailure = { step, reason: 'No eligible members have linked Zwift IDs. Check the user profiles.', status: 422 }
      } else {
        step = 'ZwiftRacing'
        const zwiftIds = [...new Set(linked.map(member => member.zwiftId))]
        const { riders, requested, error } = await fetchRiderDemographics(zwiftIds.map(Number))
        diagnostics.ridersRequested = requested
        diagnostics.ridersReturned = riders.size
        diagnostics.recognizedAge = [...riders.values()].filter(rider => normalizeAgeBand(rider.age)).length
        diagnostics.recognizedGender = [...riders.values()].filter(rider => normalizeGender(rider.gender)).length
        missingRiders = riders.size < requested
        if (error) {
          inputFailure = { step, reason: error, status: 502 }
        } else {
          step = 'Companion gender lookup'
          const companion = await readById<{ gender?: unknown }>(
            adminDb.collection(COLLECTIONS.companionClubMembers),
            zwiftIds.filter(id => !normalizeGender(riders.get(Number(id))?.gender)),
            ['gender'],
          )
          diagnostics.companionGender = linked.filter(member => normalizeGender(companion.get(member.zwiftId)?.gender)).length
          step = 'Firestore demographic writes'
          await writeDemographics(linked, riders, companion, diagnostics)
        }
      }
    }

    step = 'Firestore demographic read-back'
    const [profiles, stored, state] = await Promise.all([
      userProfiles(ids),
      readById<StoredDemographics>(demographics, ids, ['zwiftId', 'gender', 'birthYear', 'ageHistory', 'previousAccounts']),
      refreshState.get(),
    ])
    const accounts = ids.map(id => matchingAccount(stored.get(id), parseZwiftId(profiles.get(id)?.zwiftId)))
    const snapshot = state.data()?.[year]
    const lastSuccessfulRefresh = snapshot?.toDate().toISOString() ?? null
    step = 'DIF classification'
    report = {
      year,
      reportingYears: [...new Set([year, ...reportingYears])].sort((a, b) => b - a),
      lastSuccessfulRefresh,
      ...buildDifReport(accounts, year),
    }
    if (!refresh) return reply(report)

    diagnostics.storedAge = 0
    diagnostics.storedGender = 0
    diagnostics.storedAgeAndGender = 0
    for (const account of accounts) {
      const hasAge = Number.isInteger(account?.birthYear) || Boolean(account?.ageHistory?.length)
      const hasGender = Boolean(normalizeGender(account?.gender))
      if (hasAge) diagnostics.storedAge++
      if (hasGender) diagnostics.storedGender++
      if (hasAge && hasGender) diagnostics.storedAgeAndGender++
    }
    Object.assign(diagnostics, report.quality)

    if (inputFailure) {
      const { status, ...issue } = inputFailure
      return failed(issue, status)
    }
    if (ids.length > 0 && report.total.total === 0) {
      return diagnostics.ridersReturned === 0
        ? failed({ step: 'ZwiftRacing', reason: 'ZwiftRacing returned no riders and stored data could not classify any eligible members.' }, 422)
        : failed({ step, reason: 'No eligible members have enough usable age and gender data for this reporting year.' }, 422)
    }

    let issue: DifRefreshResult['issue']
    if (missingRiders) {
      issue = { step: 'ZwiftRacing', reason: diagnostics.ridersReturned === 0
        ? 'ZwiftRacing returned no riders. The report uses stored age data.'
        : 'ZwiftRacing did not return every requested rider. Check rider availability and profile links.' }
    } else if (ids.length > 0 && !diagnostics.recognizedAge && !diagnostics.recognizedGender && !diagnostics.companionGender) {
      issue = { step: 'ZwiftRacing', reason: 'The refresh found no recognizable age or gender values. The report uses stored demographics.' }
    } else if (report.quality.unresolved > 0) {
      issue = { step, reason: 'Some eligible members have insufficient age or gender data for this reporting year.' }
    }
    step = 'Refresh timestamp'
    const saved = await refreshState.set({ [year]: admin.firestore.FieldValue.serverTimestamp() }, { merge: true })
    report.lastSuccessfulRefresh = saved.writeTime.toDate().toISOString()
    return reply({ status: issue ? 'partial' : 'success', report, diagnostics, issue })
  } catch {
    if (refresh) return failed({ step, reason: 'An unexpected error occurred while completing this step.' }, 500)
    Sentry.captureException(new Error('Could not load DIF membership report'), {
      tags: { feature: 'dif-membership-report' },
      extra: { step },
    })
    return reply({ error: 'Could not load DIF membership report' }, 500)
  }
}

export async function GET(req: Request) {
  return handleReport(req, false)
}

export async function POST(req: Request) {
  return handleReport(req, true)
}

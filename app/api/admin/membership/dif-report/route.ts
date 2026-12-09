import type { CollectionReference } from 'firebase-admin/firestore'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { mergeMemberDemographics, normalizeGender, reportBirthYears, type MemberDemographics } from '@/app/lib/difDemographics'
import { buildDifReport, getDifEligibility, type DifReportDemographics } from '@/app/lib/difReport'
import { COLLECTIONS } from '@/app/lib/sharedConstants'
import { admin, adminDb } from '@/app/utils/firebaseAdminConfig'
import { fetchRiderDemographics } from '@/app/utils/fetchZPdata'

const users = adminDb.collection(COLLECTIONS.users)
const demographics = adminDb.collection('member_demographics')
const refreshState = demographics.doc('_refresh')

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
  if (!ids.length) return new Map<string, T>()
  const docs = await adminDb.getAll(...ids.map((id) => collection.doc(id)), { fieldMask })
  return new Map(docs.flatMap((doc) => doc.exists ? [[doc.id, doc.data() as T] as const] : []))
}

async function linkedMembers(ids: string[]) {
  const profiles = await readById<{ zwiftId?: unknown }>(users, ids, ['zwiftId'])
  return [...profiles].flatMap(([discordId, profile]) => {
    const zwiftId = parseZwiftId(profile.zwiftId)
    return zwiftId ? [{ discordId, zwiftId }] : []
  })
}

function matchingAccount(stored: StoredDemographics | undefined, zwiftId: string) {
  return stored?.zwiftId === zwiftId ? stored : stored?.previousAccounts?.[zwiftId]
}

async function refreshDemographics(ids: string[], year: number) {
  const linked = await linkedMembers(ids)
  const zwiftIds = [...new Set(linked.map((member) => member.zwiftId))]
  const riders = await fetchRiderDemographics(zwiftIds.map(Number))
  if (!riders) return false

  const observedAt = new Date().toISOString()
  const companion = await readById<{ gender?: unknown }>(
    adminDb.collection(COLLECTIONS.companionClubMembers),
    zwiftIds.filter((id) => !normalizeGender(riders.get(Number(id))?.gender)),
    ['gender'],
  )

  // Read and merge in a transaction so concurrent refreshes preserve each observation.
  for (let offset = 0; offset < linked.length; offset += 200) {
    const batch = linked.slice(offset, offset + 200)
    await adminDb.runTransaction(async (tx) => {
      const currentLinks = await tx.getAll(...batch.map(({ discordId }) => users.doc(discordId)), { fieldMask: ['zwiftId'] })
      const docRefs = batch.map(({ discordId }) => demographics.doc(discordId))
      const records = await tx.getAll(...docRefs)

      for (const [index, { zwiftId }] of batch.entries()) {
        if (parseZwiftId(currentLinks[index].data()?.zwiftId) !== zwiftId) continue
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
        if (updated === stored || (!stored && !updated.gender && !updated.ageHistory.length)) continue

        const previousAccounts = { ...stored?.previousAccounts }
        if (stored && stored.zwiftId !== zwiftId) {
          const { previousAccounts: _archive, ...oldAccount } = stored
          previousAccounts[oldAccount.zwiftId] = oldAccount
          delete previousAccounts[zwiftId]
        }
        tx.set(docRefs[index], Object.keys(previousAccounts).length ? { ...updated, previousAccounts } : updated)
      }
    })
  }

  await refreshState.set({ [year]: admin.firestore.FieldValue.serverTimestamp() }, { merge: true })
  return true
}

async function handleReport(req: Request, refresh: boolean) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error

  const now = new Date()
  const currentYear = now.getUTCFullYear()
  const year = Number(new URL(req.url).searchParams.get('year') ?? currentYear)
  if (!Number.isInteger(year) || year < 2000 || year > currentYear) {
    return NextResponse.json({ error: 'Invalid reporting year' }, { status: 400 })
  }

  try {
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
    if (refresh && !await refreshDemographics(ids, year)) {
      return NextResponse.json({ error: 'Could not refresh data from ZwiftRacing' }, { status: 502 })
    }

    const [linked, stored, state] = await Promise.all([
      linkedMembers(ids),
      readById<StoredDemographics>(demographics, ids, ['zwiftId', 'gender', 'birthYear', 'ageHistory', 'previousAccounts']),
      refreshState.get(),
    ])
    const demographicInputs = new Map<string, DifReportDemographics>()
    for (const { discordId, zwiftId } of linked) {
      const account = matchingAccount(stored.get(discordId), zwiftId)
      if (account) demographicInputs.set(discordId, {
        gender: account.gender,
        birthYears: reportBirthYears(account),
      })
    }

    const snapshot = state.data()?.[year]
    return NextResponse.json({
      year,
      reportingYears: [...new Set([year, ...reportingYears])].sort((a, b) => b - a),
      lastSuccessfulRefresh: snapshot?.toDate().toISOString() ?? null,
      ...buildDifReport(eligibleIds, demographicInputs, year),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ error: 'Could not load DIF membership report' }, { status: 500 })
  }
}

export async function GET(req: Request) {
  return handleReport(req, false)
}

export async function POST(req: Request) {
  return handleReport(req, true)
}

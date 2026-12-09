import type { MemberDemographics } from './difDemographics'

export type DifPayment = {
  id: string
  userId?: unknown
  discordId?: unknown
  status?: unknown
  coversYears?: unknown
  coveredThroughYear?: unknown
  paidAt?: unknown
  createdAt?: unknown
}

export type DifMembership = {
  id: string
  userId?: unknown
  lastPaymentId?: unknown
}

export type DifReportDemographics = {
  gender: MemberDemographics['gender']
  birthYears: { earliest: number | null; latest: number } | null
}

type Counts = { male: number; female: number; other: number; total: number }

export type DifReport = {
  rows: (Counts & { ageGroup: string })[]
  total: Counts
  quality: { eligible: number; classified: number; estimated: number; unresolved: number }
}

const AGE_GROUPS = [
  { ageGroup: '0–6', max: 6 },
  { ageGroup: '7–12', max: 12 },
  { ageGroup: '13–18', max: 18 },
  { ageGroup: '19–24', max: 24 },
  { ageGroup: '25–39', max: 39 },
  { ageGroup: '40–59', max: 59 },
  { ageGroup: '60–69', max: 69 },
  { ageGroup: '70+', max: Infinity },
]

function memberId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  return id === 'unknown' || id.includes('/') ? '' : id
}

function paymentDate(value: unknown): Date | null {
  if (value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    value = value.toDate()
  }
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? date : null
}

function paymentYears(payment: DifPayment): number[] {
  // Legacy payment records only provide the final covered year.
  const years = Array.isArray(payment.coversYears) && payment.coversYears.length
    ? payment.coversYears
    : [payment.coveredThroughYear]
  return years.filter((year): year is number => typeof year === 'number' && Number.isInteger(year) && year >= 2000 && year <= 2100)
}

function threeMonthsAfter(start: Date): number {
  const year = start.getUTCFullYear()
  const month = start.getUTCMonth() + 3
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return Date.UTC(year, month, Math.min(start.getUTCDate(), lastDay))
}

export function getDifEligibility(
  payments: readonly DifPayment[],
  memberships: readonly DifMembership[],
  year: number,
  now = new Date(),
): { eligibleIds: string[]; reportingYears: number[] } {
  const currentYear = now.getUTCFullYear()
  const reportingYears = new Set([currentYear])
  const eligibleIds = new Set<string>()
  const startOfYear = Date.UTC(year, 0, 1)
  const endOfCoverage = Math.min(now.getTime(), Date.UTC(year + 1, 0, 1))
  const membershipByPayment = new Map<string, string>()

  // The rollup can identify a legacy payment by reference. Tenure comes from
  // the payment history, including records for members who have since left.
  for (const membership of memberships) {
    const id = memberId(membership.userId) || memberId(membership.id)
    const paymentId = typeof membership.lastPaymentId === 'string' ? membership.lastPaymentId.trim() : ''
    if (!id || !paymentId) continue
    const previousId = membershipByPayment.get(paymentId)
    membershipByPayment.set(paymentId, previousId === undefined || previousId === id ? id : '')
  }

  for (const payment of payments) {
    if (String(payment.status ?? '').trim().toLowerCase() !== 'succeeded') continue
    const id = memberId(payment.userId) || memberId(payment.discordId) || membershipByPayment.get(payment.id)
    const paid = paymentDate(payment.paidAt || payment.createdAt)
    if (!id || !paid || paid > now) continue
    const paidYear = paid.getUTCFullYear()

    for (const coveredYear of paymentYears(payment)) {
      if (coveredYear >= paidYear && coveredYear <= currentYear) reportingYears.add(coveredYear)
      if (coveredYear !== year) continue
      const paidDay = Date.UTC(paidYear, paid.getUTCMonth(), paid.getUTCDate())
      const start = new Date(Math.max(startOfYear, paidDay))
      if (threeMonthsAfter(start) <= endOfCoverage) eligibleIds.add(id)
    }
  }

  return { eligibleIds: [...eligibleIds], reportingYears: [...reportingYears].sort((a, b) => b - a) }
}

function ageGroupIndex(age: number): number {
  return age >= 0 ? AGE_GROUPS.findIndex(({ max }) => age <= max) : -1
}

export function buildDifReport(
  eligibleIds: readonly string[],
  demographics: ReadonlyMap<string, DifReportDemographics>,
  year: number,
): DifReport {
  const members = new Set(eligibleIds)
  const rows = AGE_GROUPS.map(({ ageGroup }) => ({ ageGroup, male: 0, female: 0, other: 0, total: 0 }))
  const total = { male: 0, female: 0, other: 0, total: 0 }

  for (const id of members) {
    const data = demographics.get(id)
    const gender = data?.gender
    const birthYears = data?.birthYears
    if ((gender !== 'male' && gender !== 'female' && gender !== 'other') || !birthYears) continue
    // At December 31 everyone has had their birthday. Classify only when the
    // entire range of possible years falls in the same report age group.
    const youngestGroup = ageGroupIndex(year - birthYears.latest)
    const oldestGroup = ageGroupIndex(birthYears.earliest === null ? Infinity : year - birthYears.earliest)
    if (youngestGroup < 0 || youngestGroup !== oldestGroup) continue
    const row = rows[youngestGroup]
    row[gender] += 1
    row.total += 1
    total[gender] += 1
    total.total += 1
  }

  return {
    rows,
    total,
    quality: { eligible: members.size, classified: total.total, estimated: 0, unresolved: members.size - total.total },
  }
}

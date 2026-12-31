import { paymentYears } from '../../packages/shared/paymentYears.js'

type DemographicGender = 'male' | 'female' | 'other'

type AgeBand = { min: number; max: number | null }
type BirthYearRange = { earliest: number | null; latest: number }

type AgeObservation = {
  ageBand: AgeBand
  observedAt: string
  sourceAsOf: string | null
}

export type MemberDemographics = {
  zwiftId: string
  gender: DemographicGender | null
  genderSource: 'zwiftRacing' | 'companion' | null
  ageHistory: AgeObservation[]
  birthYear: number | null
  updatedAt: string
}

const zwiftRacingAgeBands: Record<string, AgeBand> = {
  jnr: { min: 13, max: 18 },
  u19: { min: 13, max: 18 },
  u23: { min: 19, max: 22 },
  snr: { min: 23, max: 29 },
  mas: { min: 30, max: 39 },
  vet: { min: 40, max: 49 },
  '23+': { min: 23, max: 29 },
  '30+': { min: 30, max: 39 },
  '40+': { min: 40, max: 49 },
  '50+': { min: 50, max: 59 },
  '60+': { min: 60, max: 69 },
  '70+': { min: 70, max: 79 },
  '80+': { min: 80, max: 89 },
  '90+': { min: 90, max: null },
}

export function normalizeAgeBand(value: unknown): AgeBand | null {
  if (typeof value !== 'string') return null
  const age = value.trim().toLowerCase()
  if (Object.hasOwn(zwiftRacingAgeBands, age)) return zwiftRacingAgeBands[age]

  const range = age.match(/^(\d{1,3})\s*[-–—]\s*(\d{1,3})$/)
  if (range && Number(range[1]) <= Number(range[2])) {
    return { min: Number(range[1]), max: Number(range[2]) }
  }
  const openRange = age.match(/^(\d{1,3})\s*\+$/)
  return openRange ? { min: Number(openRange[1]), max: null } : null
}

export function normalizeGender(value: unknown): DemographicGender | null {
  if (typeof value !== 'string') return null
  const gender = value.trim().toLowerCase()
  if (['m', 'male'].includes(gender)) return 'male'
  if (['f', 'female'].includes(gender)) return 'female'
  if (['other', 'other gender identity', 'non-binary', 'nonbinary', 'non binary'].includes(gender)) return 'other'
  return null
}

function utcDay(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:$|T.*(?:Z|[+-]\d{2}:\d{2})$)/.test(value)) return null
  const day = value.slice(0, 10)
  const calendarDay = new Date(day)
  const timestamp = new Date(value)
  if (!Number.isFinite(calendarDay.getTime()) || !Number.isFinite(timestamp.getTime())) return null
  if (calendarDay.toISOString().slice(0, 10) !== day) return null
  return timestamp.toISOString().slice(0, 10)
}

function recordedSourceDay(sourceAsOf: string | null, observedAt: string): string | null {
  if (!sourceAsOf || !utcDay(observedAt) || Date.parse(sourceAsOf) > Date.parse(observedAt)) return null
  return utcDay(sourceAsOf)
}

// Clamp leap-day birthdays. On February 28 in a non-leap year, either
// anniversary convention is possible, so include February 29 at the upper bound.
function birthDateCutoff(day: string, age: number, upper: boolean) {
  const date = new Date(day)
  const month = date.getUTCMonth()
  const year = date.getUTCFullYear() - age
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const mayIncludeLeapDay = upper && month === 1 && date.getUTCDate() === 28 &&
    new Date(Date.UTC(date.getUTCFullYear(), 2, 0)).getUTCDate() === 28
  return Date.UTC(year, month, Math.min(lastDay, mayIncludeLeapDay ? 29 : date.getUTCDate()))
}

function validAgeBand(ageBand: AgeBand | undefined): ageBand is AgeBand {
  return Boolean(ageBand && Number.isInteger(ageBand.min) && ageBand.min >= 0 &&
    (ageBand.max === null || (Number.isInteger(ageBand.max) && ageBand.max >= ageBand.min)))
}

export function possibleBirthYears(ageHistory: AgeObservation[]): BirthYearRange | null {
  let earliest = -Infinity
  let latest = Infinity
  for (const { ageBand, observedAt, sourceAsOf } of ageHistory) {
    const sourceDay = recordedSourceDay(sourceAsOf, observedAt)
    if (!sourceDay || !validAgeBand(ageBand)) continue
    latest = Math.min(latest, birthDateCutoff(sourceDay, ageBand.min, true))
    if (ageBand.max !== null) {
      earliest = Math.max(earliest, birthDateCutoff(sourceDay, ageBand.max + 1, false) + 86_400_000)
    }
  }
  if (earliest > latest || !Number.isFinite(latest)) return null
  return {
    earliest: Number.isFinite(earliest) ? new Date(earliest).getUTCFullYear() : null,
    latest: new Date(latest).getUTCFullYear(),
  }
}

export function mergeMemberDemographics(
  previous: MemberDemographics | undefined,
  input: {
    zwiftId: string
    age?: unknown
    gender?: unknown
    companionGender?: unknown
    sourceAsOf?: string | null
    observedAt: string
  },
): MemberDemographics {
  const existing = previous?.zwiftId === input.zwiftId ? previous : undefined
  const isLatest = !existing || input.observedAt >= existing.updatedAt
  let gender = existing?.gender ?? null
  let genderSource = existing?.genderSource ?? null
  const zwiftRacingGender = normalizeGender(input.gender)
  const companionGender = normalizeGender(input.companionGender)
  if (zwiftRacingGender && (isLatest || genderSource !== 'zwiftRacing')) {
    gender = zwiftRacingGender
    genderSource = 'zwiftRacing'
  } else if (companionGender && genderSource !== 'zwiftRacing' && (isLatest || !gender)) {
    gender = companionGender
    genderSource = 'companion'
  }

  let ageHistory = existing?.ageHistory ?? []
  const ageBand = normalizeAgeBand(input.age)
  const observationDay = utcDay(input.observedAt)
  const sourceDay = recordedSourceDay(input.sourceAsOf ?? null, input.observedAt)
  if (ageBand && observationDay && !ageHistory.some(observation =>
    observation.ageBand.min === ageBand.min && observation.ageBand.max === ageBand.max &&
    utcDay(observation.observedAt) === observationDay && utcDay(observation.sourceAsOf) === sourceDay
  )) {
    const sourceAsOf = sourceDay ? input.sourceAsOf ?? null : null
    ageHistory = [...ageHistory, { ageBand, observedAt: input.observedAt, sourceAsOf }]
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
  }
  if (existing && ageHistory === existing.ageHistory && gender === existing.gender && genderSource === existing.genderSource) {
    return existing
  }

  let birthYear = existing?.birthYear ?? null
  if (birthYear === null && sourceDay && ageHistory !== existing?.ageHistory) {
    const years = possibleBirthYears(ageHistory)
    if (years && years.earliest === years.latest) birthYear = years.latest
  }
  return {
    zwiftId: input.zwiftId,
    gender,
    genderSource,
    ageHistory,
    birthYear,
    updatedAt: isLatest ? input.observedAt : existing.updatedAt,
  }
}

type FirestoreRecord = Record<string, unknown> & { id: string }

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

export function paymentDate(value: unknown): Date | null {
  if (value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    value = value.toDate()
  }
  const date = value instanceof Date ? value : typeof value === 'string' || typeof value === 'number' ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? date : null
}

function succeeded(payment: FirestoreRecord) {
  return String(payment.status ?? '').trim().toLowerCase() === 'succeeded'
}

export type ReportingMember = {
  id: string
  name: string
  zwiftId: string
  years: number[]
  difYears: number[]
  coverage: Record<number, 'paid' | 'subscription_paid' | 'subscription_expected'>
  activeSubscription?: { amountDkk: number | null; activatedYear: number; nextChargeDate: string | null }
}

function isSubscription(payment: FirestoreRecord) {
  return payment.paymentProvider === 'vipps-recurring'
}

export function yearlyTotals(payments: FirestoreRecord[], members: ReportingMember[], now = new Date()) {
  const totals: Record<number, {
    count: number
    subscriptions: number
    payments: number
    totalOre: number
    subscriptionPayments: number
    subscriptionOre: number
  }> = {}
  function row(year: number) {
    return totals[year] ??= {
      count: 0, subscriptions: 0, payments: 0, totalOre: 0, subscriptionPayments: 0, subscriptionOre: 0,
    }
  }

  function addPayment(year: number, amount: number, subscription: boolean) {
    if (!Number.isFinite(amount)) return
    const ore = Math.round(amount * 100)
    const total = row(year)
    total.payments++
    total.totalOre += ore
    if (subscription) {
      total.subscriptionPayments++
      total.subscriptionOre += ore
    }
  }

  const lastYear = now.getUTCFullYear() + (now.getUTCMonth() >= 6 ? 1 : 0)
  for (let year = 2025; year <= lastYear; year++) row(year)
  for (const { coverage, activeSubscription } of members) {
    for (const [key, status] of Object.entries(coverage)) {
      const year = Number(key)
      const total = row(year)
      total.count++
      if (status === 'subscription_paid' || (activeSubscription && year >= activeSubscription.activatedYear)) {
        total.subscriptions++
      }
      if (status === 'subscription_expected' && activeSubscription?.amountDkk != null) {
        addPayment(year, activeSubscription.amountDkk, true)
      }
    }
  }

  for (const payment of payments) {
    if (!succeeded(payment)) continue
    const date = paymentDate(payment.paidAt || payment.createdAt)
    if (date) addPayment(date.getUTCFullYear(), Number(payment.amountDkk), isSubscription(payment))
  }

  return Object.keys(totals).map(Number).sort((a, b) => b - a).map(year => {
    const { totalOre, subscriptionOre, ...counts } = totals[year]
    return {
      year, ...counts,
      totalAmountDkk: totalOre / 100,
      subscriptionTotalDkk: subscriptionOre / 100,
      avgPaymentDkk: counts.payments ? totalOre / 100 / counts.payments : null,
      avgSubscriptionDkk: counts.subscriptionPayments ? subscriptionOre / 100 / counts.subscriptionPayments : null,
    }
  })
}

function* paidMemberships(payments: readonly FirestoreRecord[], memberships: readonly FirestoreRecord[]) {
  const membershipByPayment = new Map<string, string>()

  // The rollup can identify a legacy payment by reference. Coverage comes from
  // the payment history, including records for members who have since left.
  for (const membership of memberships) {
    const id = memberId(membership.userId) || memberId(membership.id)
    const paymentId = typeof membership.lastPaymentId === 'string' ? membership.lastPaymentId.trim() : ''
    if (!id || !paymentId) continue
    const previousId = membershipByPayment.get(paymentId)
    membershipByPayment.set(paymentId, previousId === undefined || previousId === id ? id : '')
  }

  for (const payment of payments) {
    if (!succeeded(payment)) continue
    const id = memberId(payment.userId) || memberId(payment.discordId) || membershipByPayment.get(payment.id)
    const rawPaidAt = payment.paidAt || payment.createdAt
    // DIF has historically excluded raw numeric timestamps.
    const timestamp = paymentDate(rawPaidAt)
    const paid = typeof rawPaidAt === 'number' ? null : timestamp
    if (!id) continue
    for (const year of paymentYears(payment)) {
      yield { id, payment, year, paid, timestamp, eligible: !!paid && paid.getTime() < Date.UTC(year, 9, 1) }
    }
  }
}

export function payingMembersById(payments: FirestoreRecord[], memberships: FirestoreRecord[]) {
  const members = new Map<string, ReportingMember>()
  const nameDates = new Map<string, number>()
  for (const { id, payment, year, timestamp, eligible } of paidMemberships(payments, memberships)) {
    const member: ReportingMember = members.get(id) ?? { id, name: '', zwiftId: '', years: [], difYears: [], coverage: {} }
    const name = String(payment.fullName || '').trim()
    const date = timestamp?.getTime() ?? -Infinity
    if (name && (!member.name || date > (nameDates.get(id) ?? -Infinity))) {
      member.name = name
      nameDates.set(id, date)
    }
    member.zwiftId ||= String(payment.zwiftId || '').trim()
    if (!member.coverage[year]) member.years.push(year)
    if (isSubscription(payment)) member.coverage[year] = 'subscription_paid'
    else member.coverage[year] ??= 'paid'
    if (eligible && !member.difYears.includes(year)) member.difYears.push(year)
    members.set(id, member)
  }
  return members
}

export function getDifEligibility(
  payments: readonly FirestoreRecord[],
  memberships: readonly FirestoreRecord[],
  year: number,
  now = new Date(),
): { eligibleIds: string[]; reportingYears: number[] } {
  const currentYear = now.getUTCFullYear()
  const reportingYears = new Set([currentYear])
  const eligibleIds = new Set<string>()
  for (const { id, year: coveredYear, paid, eligible } of paidMemberships(payments, memberships)) {
    if (!paid) continue
    if (coveredYear >= paid.getUTCFullYear() && coveredYear <= currentYear) reportingYears.add(coveredYear)
    if (coveredYear === year && eligible) eligibleIds.add(id)
  }

  return { eligibleIds: [...eligibleIds], reportingYears: [...reportingYears].sort((a, b) => b - a) }
}

function ageGroupIndex(age: number): number {
  return age >= 0 ? AGE_GROUPS.findIndex(({ max }) => age <= max) : -1
}

function unambiguousGroup(year: number, years: BirthYearRange | null): number {
  if (!years) return -1
  // On December 31 everyone has had their birthday for the reporting year.
  const youngestGroup = ageGroupIndex(year - years.latest)
  const oldestGroup = ageGroupIndex(years.earliest === null ? Infinity : year - years.earliest)
  return youngestGroup === oldestGroup ? youngestGroup : -1
}

export function memberAge(account?: MemberDemographics) {
  let current: (BirthYearRange & { day: string; band: AgeBand }) | undefined
  let bounded: typeof current
  for (const { ageBand, observedAt, sourceAsOf } of account?.ageHistory ?? []) {
    // Retrieval dates are useful for estimates, never for establishing a year.
    const day = recordedSourceDay(sourceAsOf, observedAt) ?? utcDay(observedAt)
    if (!day || !validAgeBand(ageBand)) continue
    // Older records may have stored numeric provider aliases as open intervals.
    const band = ageBand.max === null ? zwiftRacingAgeBands[`${ageBand.min}+`] ?? ageBand : ageBand
    const year = Number(day.slice(0, 4))
    const observation = { day, band, latest: year - band.min, earliest: band.max === null ? null : year - band.max }
    if (!current || day >= current.day) current = observation
    if (band.max !== null && (!bounded || day >= bounded.day)) bounded = observation
  }

  const band = current?.band
  const ageGroup = !band ? null : band.max === null ? `${band.min}+` : `${band.min}–${band.max}`
  const established = account && Number.isInteger(account.birthYear) ? account.birthYear : null
  if (established !== null || !current) {
    return { birthYear: established, estimated: false, ageGroup, range: null }
  }

  // An open band can constrain the last bounded interval, but has no midpoint on its own.
  let birthYear = null
  if (bounded?.earliest != null) {
    const youngest = Math.min(current.latest, bounded.latest)
    if (bounded.earliest <= youngest) birthYear = Math.floor((bounded.earliest + youngest) / 2)
  }
  // DIF confidence includes birthdays still to come in the observation year.
  const range = {
    earliest: current.earliest === null ? null : current.earliest - (current.day.endsWith('-12-31') ? 0 : 1),
    latest: current.latest,
  }
  return { birthYear, estimated: birthYear !== null, ageGroup, range }
}

export function buildDifReport(
  accounts: (MemberDemographics | undefined)[],
  year: number,
) {
  const genders = ['male', 'female', 'other'] as const
  const emptyCounts = () => ({ male: 0, female: 0, other: 0, total: 0 })
  const rows = AGE_GROUPS.map(({ ageGroup }) => ({ ageGroup, ...emptyCounts() }))
  const total = emptyCounts()
  const ageCounts = AGE_GROUPS.map(() => 0)
  const genderCounts = emptyCounts()
  const unresolved: { group: number; gender: DemographicGender | null; count: number }[] = []
  let estimated = 0

  for (const account of accounts) {
    const gender = account?.gender && genders.includes(account.gender) ? account.gender : null
    const { birthYear, estimated: isEstimate, range } = memberAge(account)
    // Dated observations can establish a DIF group even when several birth years remain.
    let group = range ? unambiguousGroup(year, possibleBirthYears(account?.ageHistory ?? [])) : -1
    if (group < 0) group = unambiguousGroup(year, range)
    if (group < 0 && birthYear !== null) {
      group = ageGroupIndex(year - birthYear)
      if (isEstimate && group >= 0 && gender) estimated += 1
    }
    if (group >= 0) ageCounts[group] += 1
    if (gender) genderCounts[gender] += 1
    if (group < 0 || !gender) {
      const cohort = unresolved.find(member => member.group === group && member.gender === gender)
      if (cohort) cohort.count += 1
      else unresolved.push({ group, gender, count: 1 })
      continue
    }
    const row = rows[group]
    row[gender] += 1
    row.total += 1
    total[gender] += 1
    total.total += 1
  }

  const eligible = accounts.length
  const quality = { eligible, classified: total.total - estimated, estimated, unresolved: eligible - total.total }
  if (!quality.unresolved) return { rows, total, quality }

  const proportional = { rows: AGE_GROUPS.map(emptyCounts), total: emptyCounts() }
  // Freeze the observed distribution before applying any allocations.
  const cells = rows.flatMap((row, group) => genders.map(gender => ({ group, gender, weight: row[gender] })))
  for (const { group, gender, count } of unresolved) {
    const candidates = cells.filter(cell => (group < 0 || cell.group === group) && (!gender || cell.gender === gender))
    const matching = candidates.filter(cell => cell.weight > 0)
    const weighted = matching.length ? matching : candidates.map(cell => ({
      ...cell,
      weight: (group < 0 ? ageCounts[cell.group] : 1) * (gender ? 1 : genderCounts[cell.gender]),
    }))
    const weightTotal = weighted.reduce((sum, cell) => sum + cell.weight, 0)
    if (!weightTotal) continue

    // Largest remainder, with ties in table order (age group, then gender).
    const shares = weighted.map(cell => {
      const quota = count * cell.weight
      return { ...cell, whole: Math.floor(quota / weightTotal), remainder: quota % weightTotal }
    }).sort((a, b) => b.remainder - a.remainder)
    const leftover = count - shares.reduce((sum, share) => sum + share.whole, 0)
    shares.forEach((share, index) => {
      const added = share.whole + Number(index < leftover)
      for (const counts of [rows[share.group], total, proportional.rows[share.group], proportional.total]) {
        counts[share.gender] += added
        counts.total += added
      }
    })
  }
  return { rows, total, quality, proportional: { ...proportional, unallocated: eligible - total.total } }
}

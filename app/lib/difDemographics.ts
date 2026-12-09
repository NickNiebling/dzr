export type DemographicGender = 'male' | 'female' | 'other'

type AgeBand = { min: number; max: number | null }
type BirthYearRange = { earliest: number | null; latest: number }

export type AgeObservation = {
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
  jnr: { min: 0, max: 18 },
  u23: { min: 0, max: 22 },
  snr: { min: 23, max: 29 },
  mas: { min: 30, max: 39 },
  vet: { min: 40, max: 49 },
  '50+': { min: 50, max: 59 },
  '60+': { min: 60, max: 69 },
  '70+': { min: 70, max: 79 },
  '80+': { min: 80, max: 89 },
  '90+': { min: 90, max: null },
}

function normalizeAgeBand(value: unknown): AgeBand | null {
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
  switch (value.trim().toLowerCase()) {
    case 'm':
    case 'male':
      return 'male'
    case 'f':
    case 'female':
      return 'female'
    case 'non-binary':
    case 'non binary':
    case 'nonbinary':
    case 'other gender identity':
    case 'other':
      return 'other'
    default:
      return null
  }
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

const dayMs = 86_400_000

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

function birthDateCutoff(day: string, age: number, includePossibleLeapDay: boolean): number {
  const cutoff = new Date(day)
  const sourceYear = cutoff.getUTCFullYear()
  const year = sourceYear - age
  const isEndOfFebruary = cutoff.getUTCMonth() === 1 && cutoff.getUTCDate() >= 28
  const sourceDay = cutoff.getUTCDate()
  cutoff.setUTCFullYear(year)
  if (isEndOfFebruary) {
    // Both February 28 and March 1 can be used as the anniversary of a leap-day birth.
    const possibleDay = includePossibleLeapDay && !isLeapYear(sourceYear) ? 29 : sourceDay
    cutoff.setUTCMonth(1, Math.min(isLeapYear(year) ? 29 : 28, possibleDay))
  }
  return cutoff.getTime()
}

export function possibleBirthYears(ageHistory: AgeObservation[]): BirthYearRange | null {
  let earliest = -Infinity
  let latest = Infinity
  for (const { ageBand, observedAt, sourceAsOf } of ageHistory) {
    const sourceDay = recordedSourceDay(sourceAsOf, observedAt)
    if (!sourceDay) continue

    latest = Math.min(latest, birthDateCutoff(sourceDay, ageBand.min, true))
    if (ageBand.max !== null) {
      // The rider has yet to reach the next age above the band.
      earliest = Math.max(earliest, birthDateCutoff(sourceDay, ageBand.max + 1, false) + dayMs)
    }
  }
  if (!Number.isFinite(latest) || earliest > latest) return null
  return {
    earliest: Number.isFinite(earliest) ? new Date(earliest).getUTCFullYear() : null,
    latest: new Date(latest).getUTCFullYear(),
  }
}

export function reportBirthYears({ birthYear, ageHistory }: Pick<MemberDemographics, 'birthYear' | 'ageHistory'>): BirthYearRange | null {
  if (birthYear !== null) return { earliest: birthYear, latest: birthYear }

  if (ageHistory.some(({ sourceAsOf, observedAt }) => recordedSourceDay(sourceAsOf, observedAt))) {
    return possibleBirthYears(ageHistory)
  }

  // An undated band supplies only a minimum age by the time it was retrieved.
  let latest = Infinity
  for (const { ageBand, observedAt } of ageHistory) {
    const day = utcDay(observedAt)
    if (day) latest = Math.min(latest, Number(day.slice(0, 4)) - ageBand.min)
  }
  return Number.isFinite(latest) ? { earliest: null, latest } : null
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

  const years = possibleBirthYears(ageHistory)
  return {
    zwiftId: input.zwiftId,
    gender,
    genderSource,
    ageHistory,
    birthYear: years && years.earliest === years.latest ? years.latest : null,
    updatedAt: isLatest ? input.observedAt : existing.updatedAt,
  }
}

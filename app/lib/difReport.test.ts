import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDifReport, getDifEligibility, mergeMemberDemographics, possibleBirthYears } from './difReport.ts'

const payment = (id: string, paidAt: string, overrides: Record<string, unknown> = {}) => ({
  id,
  userId: id,
  status: 'succeeded',
  coversYears: [2025],
  paidAt,
  ...overrides,
})

test('historical eligibility uses paid coverage during the reporting year', () => {
  const memberships = [
    { id: 'former', currentStatus: 'community' },
    { id: 'free', currentStatus: 'community' },
    { id: 'legacy', lastPaymentId: 'legacy-payment' },
  ]
  const { eligibleIds, reportingYears } = getDifEligibility([
    payment('former', '2025-10-01T12:00:00Z'),
    payment('duplicate', '2025-08-01', { userId: 'former' }),
    payment('too-late', '2025-10-02'),
    payment('prepaid', '2024-12-01', { coversYears: [2025, 2026] }),
    payment('wrong-year', '2025-03-01', { coversYears: [2024, 2026] }),
    payment('later', '2026-01-01'),
    payment('refunded', '2025-02-01', { status: 'refunded' }),
    payment('pending', '2025-02-01', { status: 'created' }),
    payment('without-date', '', { coveredThroughYear: 2025, coversYears: [] }),
    payment('without-coverage', '2025-01-01', { coversYears: [] }),
    payment('legacy-payment', '', {
      userId: undefined,
      createdAt: { toDate: () => new Date('2025-01-01') },
      coversYears: undefined,
      coveredThroughYear: 2025,
    }),
    payment('legacy-other-year', '2025-01-01', { coversYears: undefined, coveredThroughYear: 2026 }),
  ], memberships, 2025, new Date('2026-08-01'))

  assert.deepEqual(eligibleIds, ['former', 'prepaid', 'legacy'])
  assert.deepEqual(reportingYears, [2026, 2025])
})

test('current-year tenure is limited to elapsed calendar months', () => {
  const payments = [
    payment('new', '2026-01-31', { coversYears: [2026] }),
    payment('april', '2026-04-01', { coversYears: [2026] }),
    payment('prepaid', '2025-08-01', { coversYears: [2026] }),
  ]

  assert.deepEqual(getDifEligibility(payments, [], 2026, new Date('2026-03-31')).eligibleIds, [])
  assert.deepEqual(getDifEligibility(payments, [], 2026, new Date('2026-04-29')).eligibleIds, ['prepaid'])
  assert.deepEqual(getDifEligibility(payments, [], 2026, new Date('2026-04-30')).eligibleIds, ['new', 'prepaid'])
})

test('DIF age groups include both boundaries using age on December 31', () => {
  const year = 2025
  const ages = [0, 6, 7, 12, 13, 18, 19, 24, 25, 39, 40, 59, 60, 69, 70, 100]
  const member = mergeMemberDemographics(undefined, { zwiftId: '1', gender: 'female', observedAt: '2025-01-01' })
  const accounts = ages.map(age => ({ ...member, birthYear: year - age }))
  const report = buildDifReport(accounts, year)

  assert.deepEqual(report.rows.map(({ ageGroup, female }) => [ageGroup, female]), [
    ['0–6', 2], ['7–12', 2], ['13–18', 2], ['19–24', 2],
    ['25–39', 2], ['40–59', 2], ['60–69', 2], ['70+', 2],
  ])
})

test('known, ambiguous and missing demographics reconcile to the eligible count', () => {
  const input = { zwiftId: '1', gender: 'male', observedAt: '2025-12-31' }
  const dated = mergeMemberDemographics(undefined, { ...input, age: 'Mas', sourceAsOf: input.observedAt })
  const older = mergeMemberDemographics(undefined, { ...input, gender: 'other', age: '70+' })
  const ambiguous = mergeMemberDemographics(undefined, { ...input, age: '60+' })
  const report = buildDifReport([dated, older, ambiguous, { ...older, gender: null }, undefined, undefined], 2025)
  assert.deepEqual(report.quality, { eligible: 6, classified: 2, estimated: 0, unresolved: 4 })
  assert.deepEqual(report.total, { male: 1, female: 0, other: 1, total: 2 })
  assert.equal(report.rows.reduce((sum, row) => sum + row.total, 0), report.total.total)
})

function observe(age: string, observedAt: string, sourceAsOf: string | null = null) {
  return { zwiftId: '123', age, observedAt, sourceAsOf }
}

test('dated transitions narrow the birth year and conflicting dates invalidate it', () => {
  const first = mergeMemberDemographics(undefined, observe('Vet', '2025-05-11', '2025-05-10'))
  assert.deepEqual(possibleBirthYears(first.ageHistory), { earliest: 1975, latest: 1985 })
  const next = mergeMemberDemographics(first, observe('50+', '2025-08-11', '2025-08-10'))
  assert.equal(next.birthYear, 1975)

  const exact = mergeMemberDemographics(undefined, observe('40–40', '2024-01-02', '2024-01-01'))
  const conflict = mergeMemberDemographics(exact, observe('39–39', '2024-02-02', '2024-02-01'))
  assert.equal(conflict.birthYear, null)
  assert.equal(possibleBirthYears(conflict.ageHistory, true), null)
})

test('retain distinct retrieval days and narrow years only on new dated evidence', () => {
  const input = observe('Vet', '2025-12-31', '2020-12-31')
  const first = mergeMemberDemographics(undefined, input)
  assert.strictEqual(mergeMemberDemographics(first, { ...input, observedAt: '2025-12-31T23:59:59Z' }), first)
  const next = mergeMemberDemographics(first, { ...input, observedAt: '2026-01-01' })
  assert.equal(next.ageHistory.length, 2)
  assert.deepEqual(possibleBirthYears(next.ageHistory), { earliest: 1971, latest: 1980 })
  const fresh = mergeMemberDemographics(next, observe('Vet', '2026-01-02', '2022-12-31'))
  assert.deepEqual(possibleBirthYears(fresh.ageHistory), { earliest: 1973, latest: 1980 })
})

test('undated, invalid and future source dates establish only a minimum age by retrieval', () => {
  for (const date of [null, '2026-02-30', '2026-03-02']) {
    const member = mergeMemberDemographics(undefined, observe('70+', '2026-03-01', date))
    assert.equal(member.ageHistory[0].sourceAsOf, null)
    assert.equal(member.birthYear, null)
    assert.deepEqual(possibleBirthYears(member.ageHistory, true), { earliest: null, latest: 1956 })
  }
})

test('merge missing and late observations without losing history or downgrading gender', () => {
  const input = observe('Mas', '2025-01-01')
  const fallback = mergeMemberDemographics(undefined, { ...input, companionGender: 'Female' })
  assert.equal(fallback.genderSource, 'companion')
  const primary = mergeMemberDemographics(fallback, { ...input, gender: 'Non-binary' })
  assert.equal(primary.gender, 'other')
  assert.strictEqual(mergeMemberDemographics(primary, { ...input, age: '', companionGender: 'Male' }), primary)
  const older = mergeMemberDemographics(primary, { ...observe('Mas', '2024-01-01'), gender: 'Male' })
  assert.equal(older.gender, 'other')
  assert.equal(older.updatedAt, primary.updatedAt)
  assert.deepEqual(older.ageHistory.map(o => o.observedAt), ['2024-01-01', '2025-01-01'])
})

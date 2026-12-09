import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDifReport, getDifEligibility } from './difReport.ts'
import type { DifPayment, DifReportDemographics } from './difReport.ts'

const payment = (id: string, paidAt: string, overrides: Partial<DifPayment> = {}): DifPayment => ({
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
  const demographics = new Map(ages.map((age) => [String(age), {
    gender: 'female' as const,
    birthYears: { earliest: year - age, latest: year - age },
  }]))
  const report = buildDifReport([...demographics.keys()], demographics, year)

  assert.deepEqual(report.rows.map(({ ageGroup, female }) => [ageGroup, female]), [
    ['0–6', 2], ['7–12', 2], ['13–18', 2], ['19–24', 2],
    ['25–39', 2], ['40–59', 2], ['60–69', 2], ['70+', 2],
  ])
})

test('classifications and unresolved members reconcile to unique eligible members', () => {
  const demographics = new Map<string, DifReportDemographics>([
    ['range', { gender: 'male', birthYears: { earliest: 1986, latest: 1995 } }],
    ['older', { gender: 'other', birthYears: { earliest: null, latest: 1955 } }],
    ['boundary', { gender: 'female', birthYears: { earliest: 1985, latest: 1986 } }],
    ['no-gender', { gender: null, birthYears: { earliest: 1990, latest: 1990 } }],
    ['no-age', { gender: 'female', birthYears: null }],
  ])
  const report = buildDifReport(['range', 'range', 'older', 'boundary', 'no-gender', 'no-age', 'no-data'], demographics, 2025)

  assert.deepEqual(report.quality, { eligible: 6, classified: 2, estimated: 0, unresolved: 4 })
  assert.deepEqual(report.total, { male: 1, female: 0, other: 1, total: 2 })
  assert.equal(report.rows.reduce((sum, row) => sum + row.total, 0), report.total.total)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { zwiftIdIssue } from './zwiftId.ts'
import { fetchRiderDemographics } from '../utils/fetchZPdata.ts'
import { memberAge, yearlyTotals, buildDifReport, getDifEligibility, payingMembersById, mergeMemberDemographics, paymentDate, possibleBirthYears } from './difReport.ts'

const payment = (id: string, paidAt: string, overrides: Record<string, unknown> = {}) => ({
  id,
  userId: id,
  status: 'succeeded',
  coversYears: [2025],
  paidAt,
  ...overrides,
})

test('payment dates accept epoch milliseconds and reject invalid timestamps', () => {
  const date = new Date('2025-01-01T00:00:00Z')
  assert.deepEqual(paymentDate(date.getTime()), date)
  assert.equal(paymentDate('invalid date'), null)
})

test('historical eligibility requires paid coverage before October 1 and counts each member once', () => {
  const memberships = [
    { id: 'former', currentStatus: 'community' },
    { id: 'free', currentStatus: 'community' },
    { id: 'legacy', lastPaymentId: 'legacy-payment' },
  ]
  const { eligibleIds, reportingYears } = getDifEligibility([
    payment('former', '2025-09-30T23:59:59.999Z'),
    payment('too-late', '2025-10-01T00:00:00Z'),
    payment('prepaid', '2024-12-01', { coversYears: [2025, 2026] }),
    payment('duplicate', '2025-08-01', { userId: 'prepaid' }),
    payment('wrong-year', '2025-03-01', { coversYears: [2024, 2026] }),
    payment('later', '2026-01-01'),
    payment('refunded', '2025-02-01', { status: 'refunded' }),
    payment('pending', '2025-02-01', { status: 'created' }),
    payment('without-date', '', { coveredThroughYear: 2025, coversYears: [] }),
    payment('numeric-date', '', { paidAt: Date.UTC(2025, 0, 1) }),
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

test('eligibility includes prepaid coverage and is independent of the report generation date', () => {
  const payments = [
    payment('prepaid', '2025-12-01', { coversYears: [2026] }),
    payment('january', '2026-01-31', { coversYears: [2026] }),
    payment('september', '2026-09-30', { coversYears: [2026] }),
  ]

  for (const date of ['2026-03-31', '2026-10-01', '2027-01-01']) {
    assert.deepEqual(getDifEligibility(payments, [], 2026, new Date(date)).eligibleIds, ['prepaid', 'january', 'september'], date)
  }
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

test('younger ZwiftRacing categories store estimated age bands', () => {
  for (const [age, min, max] of [
    ['Jnr', 13, 18],
    ['U19', 13, 18],
    ['U23', 19, 22],
  ] as const) {
    const member = mergeMemberDemographics(undefined, observe(age, '2025-12-31'))

    assert.deepEqual(member.ageHistory.map(({ ageBand }) => ageBand), [{ min, max }], age)
    assert.equal(member.birthYear, null, age)
  }
})

test('individual age estimates remain separate from proportional allocations', () => {
  const input = { zwiftId: '1', gender: 'male', observedAt: '2025-12-31' }
  const dated = mergeMemberDemographics(undefined, { ...input, age: '30+', sourceAsOf: input.observedAt })
  const undated = mergeMemberDemographics(undefined, { ...input, gender: 'other', age: '40+' })
  const ambiguous = mergeMemberDemographics(undefined, { ...input, gender: 'female', age: '23+' })
  const open = mergeMemberDemographics(undefined, { ...input, age: '90+' })
  const unresolved = mergeMemberDemographics(undefined, { ...input, age: '65+' })
  const noAge = mergeMemberDemographics(undefined, input)
  const report = buildDifReport([dated, undated, ambiguous, open, unresolved, noAge, { ...undated, gender: null }, undefined], 2025)

  assert.deepEqual(report.quality, { eligible: 8, classified: 3, estimated: 1, unresolved: 4 })
  assert.deepEqual(report.total, { male: 5, female: 1, other: 2, total: 8 })
  assert.deepEqual(report.proportional?.total, { male: 3, female: 0, other: 1, total: 4 })
  assert.equal(report.total.total, report.quality.eligible)
  assert.equal(report.proportional?.unallocated, 0)
  assert.equal(report.rows.find(row => row.ageGroup === '25–39')?.female, 1)
  assert.equal(report.rows.find(row => row.ageGroup === '40–59')?.other, 2)
  assert.equal(report.rows.reduce((sum, row) => sum + row.total, 0), report.total.total)
  assert.equal(ambiguous.birthYear, null)

  const legacy = { ...undated, ageHistory: [{ ...undated.ageHistory[0], ageBand: { min: 40, max: null } }] }
  assert.equal(buildDifReport([legacy], 2025).quality.classified, 1)
})

test('proportional allocations preserve known attributes when matching data is sparse', () => {
  const member = mergeMemberDemographics(undefined, { ...observe('40+', '2025-12-31'), gender: 'male' })
  const ageOnly = { ...member, birthYear: 2000, gender: null }
  const genderOnly = { ...member, ageHistory: [], gender: 'other' as const }
  const accounts = [member, ageOnly, genderOnly]
  const before = structuredClone(accounts)
  const report = buildDifReport(accounts, 2025)

  assert.deepEqual(report.rows.find(row => row.ageGroup === '25–39'), {
    ageGroup: '25–39', male: 1, female: 0, other: 1, total: 2,
  })
  assert.deepEqual(report.total, { male: 2, female: 0, other: 1, total: 3 })
  assert.deepEqual(accounts, before)

  const partialOnly = buildDifReport([ageOnly, genderOnly], 2025)
  assert.equal(partialOnly.quality.unresolved, 2)
  assert.equal(partialOnly.rows.find(row => row.ageGroup === '25–39')?.other, 2)
  assert.equal(partialOnly.total.total, partialOnly.quality.eligible)
})

test('largest remainder allocates by weight and breaks ties in table order', () => {
  const member = mergeMemberDemographics(undefined, { ...observe('40+', '2025-12-31'), gender: 'male' })
  const accounts = [member, member, { ...member, gender: 'female' as const },
    { ...member, gender: 'other' as const }, undefined, undefined]
  const report = buildDifReport(accounts, 2025)

  assert.deepEqual(report.proportional?.total, { male: 1, female: 1, other: 0, total: 2 })
  assert.deepEqual(buildDifReport(accounts.toReversed(), 2025), report)
  assert.equal(report.total.total, accounts.length)
})

test('proportional estimation requires data for the missing attributes', () => {
  const genderOnly = mergeMemberDemographics(undefined, { zwiftId: '1', gender: 'male', observedAt: '2025-01-01' })
  for (const accounts of [[undefined, undefined], [genderOnly, undefined]]) {
    const report = buildDifReport(accounts, 2025)

    assert.equal(report.quality.eligible, 2)
    assert.equal(report.total.total, 0)
    assert.equal(report.proportional?.total.total, 0)
    assert.equal(report.proportional?.unallocated, 2)
  }
})

test('historical reports adjust the latest usable age band and prefer a verified birth year', () => {
  const first = mergeMemberDemographics(undefined, { ...observe('U23', '2024-01-01'), gender: 'female' })
  const latest = mergeMemberDemographics(first, observe('23+', '2025-12-31'))
  const verified = mergeMemberDemographics({ ...latest, birthYear: 2000 }, observe('23+', '2026-01-01'))
  const report = buildDifReport([latest, verified], 2023)

  assert.equal(verified.birthYear, 2000)
  assert.equal(report.rows.find(row => row.ageGroup === '19–24')?.female, 2)
  assert.deepEqual(report.quality, { eligible: 2, classified: 1, estimated: 1, unresolved: 0 })
  assert.deepEqual(report.total, { male: 0, female: 2, other: 0, total: 2 })
  assert.equal('proportional' in report, false)
})

test('dated U23 and 23+ observations establish a DIF group without an exact year', () => {
  const first = mergeMemberDemographics(undefined, { ...observe('U23', '2023-12-31', '2023-12-31'), gender: 'female' })
  const member = mergeMemberDemographics(first, observe('23+', '2025-12-31', '2025-12-31'))
  assert.equal(member.birthYear, null)
  assert.deepEqual(possibleBirthYears(member.ageHistory), { earliest: 2001, latest: 2002 })

  const report = buildDifReport([member], 2025)
  assert.equal(report.rows.find(row => row.ageGroup === '19–24')?.female, 1)
  assert.equal(report.quality.classified, 1)
  assert.equal(report.quality.estimated, 0)
})

test('an open age band can estimate from a compatible earlier bounded observation', () => {
  const first = mergeMemberDemographics(undefined, { ...observe('60+', '2025-01-01'), gender: 'male' })
  const latest = mergeMemberDemographics(first, observe('65+', '2025-12-31'))
  const incompatible = mergeMemberDemographics(first, observe('75+', '2025-12-31'))
  const compatibleReport = buildDifReport([latest], 2025)

  assert.equal(memberAge(latest).birthYear, 1958)
  assert.equal(compatibleReport.quality.estimated, 1)
  assert.equal(compatibleReport.rows.find(row => row.ageGroup === '60–69')?.male, 1)
  assert.equal(buildDifReport([incompatible], 2019).quality.unresolved, 1)
})

function observe(age: string, observedAt: string, sourceAsOf: string | null = null) {
  return { zwiftId: '123', age, observedAt, sourceAsOf }
}

test('midpoints use the latest effective year even after a stale refresh', () => {
  const first = mergeMemberDemographics(undefined, observe('Vet', '2025-12-31'))
  const stale = mergeMemberDemographics(first, observe('Mas', '2026-01-05', '2023-12-31'))
  const age = memberAge(stale)
  assert.equal(age.birthYear, 1980)
  assert.equal(age.ageGroup, '40–49')
  assert.equal(age.estimated, true)
  assert.equal(stale.birthYear, null)
  assert.equal(memberAge().birthYear, null)
})

test('dated transitions establish a year only when the evidence agrees', () => {
  const first = mergeMemberDemographics(undefined, observe('Vet', '2025-05-11', '2025-05-10'))
  assert.deepEqual(possibleBirthYears(first.ageHistory), { earliest: 1975, latest: 1985 })
  const next = mergeMemberDemographics(first, observe('50+', '2025-08-11', '2025-08-10'))
  assert.equal(next.birthYear, 1975)

  const later = mergeMemberDemographics(next, observe('30+', '2026-01-01', '2026-01-01'))
  assert.equal(memberAge(later).birthYear, 1975)
  assert.equal(memberAge(later).estimated, false)

  const exact = mergeMemberDemographics(undefined, observe('40–40', '2024-01-02', '2024-01-01'))
  const conflict = mergeMemberDemographics(exact, observe('39–39', '2024-02-02', '2024-02-01'))
  assert.equal(conflict.birthYear, null)
  assert.equal(possibleBirthYears(conflict.ageHistory), null)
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

test('undated, invalid and future source dates provide no verified birth years', () => {
  for (const date of [null, '2026-02-30', '2026-03-02']) {
    const member = mergeMemberDemographics(undefined, observe('70+', '2026-03-01', date))
    assert.equal(member.ageHistory[0].sourceAsOf, null)
    assert.equal(member.birthYear, null)
    assert.equal(possibleBirthYears(member.ageHistory), null)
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

test('ZwiftRacing demographics distinguish empty matches from configuration and request failures', async (t) => {
  const previousKey = process.env.ZR_AUTH_KEY
  t.after(() => {
    if (previousKey === undefined) delete process.env.ZR_AUTH_KEY
    else process.env.ZR_AUTH_KEY = previousKey
  })

  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  delete process.env.ZR_AUTH_KEY
  assert.deepEqual(await fetchRiderDemographics([123]), {
    riders: new Map(),
    requested: 0,
    error: 'ZwiftRacing API key is missing (ZR_AUTH_KEY).',
  })
  assert.equal(fetch.mock.callCount(), 0)

  process.env.ZR_AUTH_KEY = 'test-key'
  assert.deepEqual(await fetchRiderDemographics([123]), { riders: new Map(), requested: 1, error: null })

  fetch.mock.mockImplementationOnce(async () => Response.json([{ riderId: 123, age: '30+', ageAsOf: '2025-01-01', gender: 'F' }]))
  const { riders, error } = await fetchRiderDemographics([123, 456])
  assert.equal(error, null)
  assert.equal(riders.size, 1)
  assert.equal(riders.get(123)?.age, '30+')
  assert.equal(riders.get(123)?.sourceAsOf, '2025-01-01')
  assert.equal(riders.get(123)?.gender, 'F')

  const unexpectedResponse = 'ZwiftRacing returned an unexpected rider response.'
  const failures = [
    [() => Response.json({ message: 'Unauthorized' }, { status: 401 }), 'ZwiftRacing rejected the API key.'],
    [() => Response.json({ riders: [] }), unexpectedResponse],
    [() => new Response('<html>'), unexpectedResponse],
    [() => { throw new DOMException('timeout', 'TimeoutError') }, 'ZwiftRacing request timed out.'],
  ] as const
  for (const [response, error] of failures) {
    fetch.mock.mockImplementationOnce(async () => response())
    assert.deepEqual(await fetchRiderDemographics([123]), { riders: new Map(), requested: 1, error })
  }
})

test('paying members merge legacy and repeat payments and keep late coverage separate from DIF', () => {
  const members = payingMembersById([
    payment('legacy', '2025-10-01', { userId: '', fullName: 'Old name', coversYears: [], coveredThroughYear: 2025 }),
    payment('renewal', '2025-12-01', { userId: 'one', coversYears: [2025, 2026, 2030], fullName: 'Ada' }),
    payment('failed', '2025-01-01', { status: 'failed' }),
  ], [{ id: 'one', lastPaymentId: 'legacy' }])
  assert.deepEqual([...members.values()], [
    { id: 'one', name: 'Ada', zwiftId: '', years: [2025, 2026, 2030], difYears: [2026, 2030],
      coverage: { 2025: 'paid', 2026: 'paid', 2030: 'paid' } },
  ])
})

test('yearly totals count unique members by coverage and payments by receipt date', () => {
  const payments = [
    payment('a', '2025-12-01', { coversYears: [2025, 2026], amountDkk: 100 }),
    payment('b', '2025-12-02', { userId: 'a', amountDkk: 25 }),
    payment('c', '2025-12-03', { status: 'failed', amountDkk: 99 }),
    payment('legacy', '2025-12-04', { userId: '', coversYears: [], coveredThroughYear: 2026, amountDkk: 10 }),
  ]
  const members = payingMembersById(payments, [{ id: 'other', lastPaymentId: 'legacy' }])
  const totals = yearlyTotals(payments, [...members.values()], new Date('2025-01-01'))
  const noSubscriptions = { subscriptions: 0, subscriptionPayments: 0, subscriptionTotalDkk: 0, avgSubscriptionDkk: null }
  assert.deepEqual(totals, [
    { year: 2026, ...noSubscriptions, count: 2, payments: 0, totalAmountDkk: 0, avgPaymentDkk: null },
    { year: 2025, ...noSubscriptions, count: 1, payments: 3, totalAmountDkk: 135, avgPaymentDkk: 45 },
  ])
})

test('Zwift ID issues distinguish missing, invalid and unreturned riders', () => {
  const missing = new Set(['123'])
  for (const value of [undefined, null, '  ']) assert.equal(zwiftIdIssue(value, missing), 'missing')
  for (const value of [0, -1, '1.2', 'abc', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(zwiftIdIssue(value, missing), 'invalid')
  }
  assert.equal(zwiftIdIssue(' 00123 ', missing), 'notFound')
  assert.equal(zwiftIdIssue(123, new Set()), '')
})

test('totals retain legacy date selection and sum DKK in øre', () => {
  const totals = yearlyTotals([
    payment('bad', 'invalid', { createdAt: '2026-01-01', amountDkk: 99 }),
    payment('zero', '', { paidAt: 0, createdAt: '2026-01-01', amountDkk: 100 }),
    payment('second', '2026-01-02', { amountDkk: 100.01 }),
  ], [], new Date('2026-02-01'))
  assert.deepEqual(totals.map(row => row.year), [2026, 2025])
  assert.equal(totals[0].totalAmountDkk, 200.01)
  assert.equal(totals[0].avgPaymentDkk, 100.005)
})

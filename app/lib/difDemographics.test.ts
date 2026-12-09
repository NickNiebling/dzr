import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeMemberDemographics, possibleBirthYears, reportBirthYears } from './difDemographics.ts'

const zwiftId = '123'

test('a dated age-band transition can establish a single birth year', () => {
  const first = mergeMemberDemographics(undefined, {
    zwiftId,
    age: 'Vet',
    observedAt: '2025-05-11T12:00:00Z',
    sourceAsOf: '2025-05-10T08:00:00Z',
  })
  assert.equal(first.birthYear, null)
  assert.equal(first.ageHistory[0].sourceAsOf, '2025-05-10T08:00:00Z')
  assert.deepEqual(possibleBirthYears(first.ageHistory), { earliest: 1975, latest: 1985 })

  const second = mergeMemberDemographics(first, {
    zwiftId,
    age: '50+',
    observedAt: '2025-08-11T12:00:00Z',
    sourceAsOf: '2025-08-10',
  })
  assert.deepEqual(possibleBirthYears(second.ageHistory), { earliest: 1975, latest: 1975 })
  assert.equal(second.birthYear, 1975)
})

test('daily retrievals preserve history without moving a stale source date', () => {
  const input = { zwiftId, age: 'Vet', sourceAsOf: '2020-12-31', observedAt: '2025-12-31T12:00:00Z' }
  const first = mergeMemberDemographics(undefined, input)
  const duplicate = mergeMemberDemographics(first, { ...input, observedAt: '2025-12-31T23:59:59Z' })
  assert.strictEqual(duplicate, first)

  const next = mergeMemberDemographics(first, { ...input, observedAt: '2026-01-01T12:00:00Z' })
  assert.equal(next.ageHistory.length, 2)
  assert.deepEqual(possibleBirthYears(next.ageHistory), { earliest: 1971, latest: 1980 })

  const updatedSource = mergeMemberDemographics(next, {
    ...input,
    sourceAsOf: '2022-12-31',
    observedAt: '2026-01-02T12:00:00Z',
  })
  assert.deepEqual(possibleBirthYears(updatedSource.ageHistory), { earliest: 1973, latest: 1980 })

  const undated = mergeMemberDemographics(next, {
    zwiftId,
    age: '50+',
    observedAt: '2026-12-31T12:00:00Z',
  })
  assert.equal(undated.ageHistory[2].sourceAsOf, null)
  assert.deepEqual(possibleBirthYears(undated.ageHistory), { earliest: 1971, latest: 1980 })
  assert.equal(possibleBirthYears([undated.ageHistory[2]]), null)
  assert.equal(undated.birthYear, null)
})

test('undated age bands provide only a one-sided report bound', () => {
  const later = mergeMemberDemographics(undefined, {
    zwiftId,
    age: '70+',
    observedAt: '2026-01-01T12:00:00Z',
  })
  assert.deepEqual(reportBirthYears(later), { earliest: null, latest: 1956 })
  assert.equal(later.birthYear, null)

  const earlier = mergeMemberDemographics(later, {
    zwiftId,
    age: '60+',
    observedAt: '2014-12-31T12:00:00Z',
  })
  assert.deepEqual(reportBirthYears(earlier), { earliest: null, latest: 1954 })
  assert.equal(earlier.birthYear, null)
  assert.equal(reportBirthYears({ birthYear: null, ageHistory: [{ ...later.ageHistory[0], observedAt: '2026-02-30' }] }), null)
})

test('conflicting source observations stay unresolved even if their birth years overlap', () => {
  const first = mergeMemberDemographics(undefined, {
    zwiftId,
    age: '40–40',
    sourceAsOf: '2024-01-01',
    observedAt: '2024-01-02T12:00:00Z',
  })
  const second = mergeMemberDemographics(first, {
    zwiftId,
    age: '39–39',
    sourceAsOf: '2024-02-01',
    observedAt: '2024-02-02T12:00:00Z',
  })
  assert.equal(second.ageHistory.length, 2)
  assert.equal(possibleBirthYears(second.ageHistory), null)
  assert.equal(reportBirthYears(second), null)
  assert.equal(second.birthYear, null)
})

test('invalid or future source dates never stand in for the observation date', () => {
  const input = { zwiftId, age: '50+', observedAt: '2026-03-01T12:00:00Z' }
  for (const sourceAsOf of ['2026-02-30', '2026-03-01T12:01:00Z', '2026-03-02']) {
    const demographics = mergeMemberDemographics(undefined, { ...input, sourceAsOf })
    assert.equal(demographics.ageHistory[0].sourceAsOf, null)
    assert.equal(possibleBirthYears(demographics.ageHistory), null)
  }
})

test('missing API data preserves valid observations and prefers valid ZwiftRacing gender', () => {
  const linked = mergeMemberDemographics(undefined, {
    zwiftId,
    age: 'Mas',
    companionGender: 'Female',
    observedAt: '2025-01-01T12:00:00Z',
  })
  assert.equal(linked.gender, 'female')
  assert.equal(linked.genderSource, 'companion')

  const primary = mergeMemberDemographics(linked, {
    zwiftId,
    gender: 'Non-binary',
    companionGender: 'Female',
    observedAt: '2024-12-31T12:00:00Z',
  })
  assert.equal(primary.gender, 'other')
  assert.equal(primary.genderSource, 'zwiftRacing')
  assert.equal(primary.updatedAt, linked.updatedAt)
  assert.strictEqual(primary.ageHistory, linked.ageHistory)

  const missing = mergeMemberDemographics(primary, {
    zwiftId,
    age: 'unknown',
    gender: null,
    companionGender: 'Female',
    observedAt: '2026-01-02T12:00:00Z',
  })
  assert.strictEqual(missing, primary)
})

test('a late-arriving refresh adds age evidence and retains the newer gender', () => {
  const newer = mergeMemberDemographics(undefined, {
    zwiftId,
    age: 'Vet',
    gender: 'Male',
    observedAt: '2025-12-31T12:00:00Z',
  })
  const merged = mergeMemberDemographics(newer, {
    zwiftId,
    age: 'Vet',
    gender: 'Female',
    sourceAsOf: '2025-06-30',
    observedAt: '2025-07-01T12:00:00Z',
  })
  assert.equal(merged.gender, 'male')
  assert.equal(merged.updatedAt, newer.updatedAt)
  assert.deepEqual(merged.ageHistory.map(observation => observation.sourceAsOf), ['2025-06-30', null])
})

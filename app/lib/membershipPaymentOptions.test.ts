import assert from 'node:assert/strict'
import test from 'node:test'
import { membershipYear, normalizePaymentOptions, paymentCoverage, paymentOptionIssue, resolvePaymentOptions, selectRenewalOption, usesPaymentOptionFallback } from './membershipPaymentOptions.ts'

test('drops options that cannot be charged', () => {
  const options = normalizePaymentOptions([
    { id: 'current', label: '2026', coversYears: [2026] },
    { id: '', label: 'missing', coversYears: [2026] },
    { id: 'bad', coversYears: [] },
    { id: 'next', label: ' 2027 ', coversYears: [2027, 2027] },
  ])
  assert.deepEqual(options, [
    { id: 'current', label: '2026', coversYears: [2026] },
    { id: 'next', label: '2027', coversYears: [2027] },
  ])
})

test('empty settings fall back to the current year', () => {
  const now = new Date('2026-10-25T08:00:00.000Z')
  assert.equal(usesPaymentOptionFallback([]), true)
  assert.equal(usesPaymentOptionFallback(undefined), true)
  assert.deepEqual(resolvePaymentOptions([], now), [
    { id: 'current', label: '2026', coversYears: [2026] },
  ])
})

test('saved options are kept as entered', () => {
  const saved = [{ id: 'current-next', label: '2026/2027', coversYears: [2027, 2026] }]
  assert.equal(usesPaymentOptionFallback(saved), false)
  assert.deepEqual(resolvePaymentOptions(saved), [
    { id: 'current-next', label: '2026/2027', coversYears: [2026, 2027] },
  ])
})

test('renewal never selects an ineligible period, even when preferred', () => {
  const options = normalizePaymentOptions([
    { id: 'next', coversYears: [2027] },
    { id: 'both', coversYears: [2026, 2027] },
  ])
  assert.equal(selectRenewalOption(options, new Set(), '', 2026), 'both')
  assert.equal(selectRenewalOption(options, new Set(), 'next', 2026), 'both')
  assert.equal(selectRenewalOption(options, new Set([2026]), '', 2026), 'next')
  assert.equal(selectRenewalOption(options, new Set([2026]), 'both', 2026), 'next')
  assert.equal(selectRenewalOption(options, new Set([2027]), '', 2026), '')
})

test('only allow next year alone when this year is covered', () => {
  const options = normalizePaymentOptions([
    { id: 'current', coversYears: [2026] },
    { id: 'next', coversYears: [2027] },
    { id: 'both', coversYears: [2026, 2027] },
  ])
  const issues = (...years: number[]) => options.map(o => paymentOptionIssue(o, new Set(years), 2026))
  assert.deepEqual(issues(), [null, 'missing-current', null])
  assert.deepEqual(issues(2025), [null, 'missing-current', null])
  assert.deepEqual(issues(2026), ['covered', null, 'covered'])
  assert.deepEqual(issues(2027), [null, 'covered', 'covered'])
  assert.deepEqual(issues(2026, 2027), ['covered', 'covered', 'covered'])
})

test('legacy coverage is exact and never fills in gaps', () => {
  const coverage = paymentCoverage([{ coveredThroughYear: 2027 }, { coversYears: [2025] }, {}])
  assert.deepEqual(coverage.coveredYears, new Set([2025, 2027]))
  assert.equal(coverage.coveredThroughYear, 2027)
  assert.equal(paymentCoverage([]).coveredThroughYear, null)
})

test('the fallback and eligibility change at Danish midnight', () => {
  const before = new Date('2026-12-31T22:59:59Z')
  const after = new Date('2026-12-31T23:00:00Z')
  const next = resolvePaymentOptions([], after)[0]
  assert.deepEqual(next.coversYears, [2027])
  assert.equal(paymentOptionIssue(next, new Set(), membershipYear(before)), 'missing-current')
  assert.equal(paymentOptionIssue(next, new Set(), membershipYear(after)), null)
})

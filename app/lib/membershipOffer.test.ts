import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isRenewalDate, membershipDate, nextUtcMidnight, offerText, renewalText, paymentCoverage, resolveMembershipOffer,
} from './membershipOffer.ts'

const offer = (today: string, ...covered: number[]) =>
  resolveMembershipOffer(today, '10-01', new Set(covered))

test('annual cutoff must exist every year', () => {
  for (const date of ['02-29', '04-31', '00-01', '01-00', '13-01', '1-1', '2026-10-01', null]) {
    assert.equal(isRenewalDate(date), false)
  }
  for (const date of ['01-01', '02-28', '10-31', '12-31']) assert.equal(isRenewalDate(date), true)
})

test('one payment covers exactly the missing years before, on and after the cutoff', () => {
  assert.deepEqual(offer('2026-09-30').coversYears, [2026])
  assert.deepEqual(offer('2026-09-30', 2026).coversYears, [])
  assert.equal(offer('2026-09-30', 2026).nextRenewalDate, '2026-10-01')
  assert.deepEqual(offer('2026-10-01').coversYears, [2026, 2027])
  assert.deepEqual(offer('2026-12-31', 2026).coversYears, [2027])
  assert.deepEqual(offer('2026-12-31', 2027).coversYears, [2026])
  assert.deepEqual(offer('2026-12-31', 2026, 2027).coversYears, [])
  assert.equal(offer('2026-12-31', 2026, 2027).nextRenewalDate, '2027-10-01')
  assert.deepEqual(offer('2027-01-01', 2026).coversYears, [2027])
  assert.deepEqual(offer('2027-01-01', 2027).coversYears, [])
  assert.deepEqual(offer('2027-10-01', 2027).coversYears, [2028])
  assert.match(offerText(offer('2026-10-01')), /2026.*2027/)
  assert.match(offerText(offer('2026-10-01', 2026, 2027)), /1\. oktober 2027/)
})

test('the cutoff and New Year change coverage at UTC midnight, even after local midnight in Denmark', () => {
  for (const [localMidnight, utcMidnight, cutoff, before, after] of [
    ['2026-07-01T00:00:00+02:00', '2026-07-01', '07-01', [2026], [2026, 2027]],
    ['2026-10-01T00:00:00+02:00', '2026-10-01', '10-01', [2026], [2026, 2027]],
    ['2027-01-01T00:00:00+01:00', '2027-01-01', '10-01', [2026, 2027], [2027]],
  ] as const) {
    const years = (now: Date) => resolveMembershipOffer(membershipDate(now), cutoff, new Set()).coversYears
    const start = new Date(localMidnight)
    const change = nextUtcMidnight(start)
    assert.equal(change, Date.parse(utcMidnight + 'T00:00:00Z'))
    assert.deepEqual(years(start), before)
    assert.deepEqual(years(new Date(change - 1)), before)
    assert.deepEqual(years(new Date(change)), after)
  }
})

test('legacy coverage is exact and never fills in gaps', () => {
  const coverage = paymentCoverage([{ coveredThroughYear: 2027 }, { coversYears: [2025] }, {}])
  assert.deepEqual(coverage.coveredYears, new Set([2025, 2027]))
  assert.equal(coverage.coveredThroughYear, 2027)
  assert.equal(paymentCoverage([]).coveredThroughYear, null)
})

test('membership uses the exact UTC year and preserves all paid years in either order', () => {
  const current = { coversYears: [2026, 2026] }
  const future = { coversYears: [], coveredThroughYear: 2027 }
  assert.equal(paymentCoverage([future], 2026).currentStatus, 'community')
  assert.equal(paymentCoverage([future], 2027).currentStatus, 'club')
  for (const payments of [[current, future], [future, current]]) {
    assert.deepEqual(paymentCoverage(payments, 2026), {
      currentStatus: 'club', coveredYears: new Set([2026, 2027]), coveredThroughYear: 2027,
    })
  }
  assert.deepEqual(paymentCoverage([{ coversYears: [1900, 2026.5, '2026', 2101] }]).coveredYears, new Set())
})

test('automatic renewal shows the first unpaid year and charges only when this year is missing', () => {
  const auto = (...years: number[]) => resolveMembershipOffer('2026-10-01', '10-01', new Set(years), 'subscription')
  assert.deepEqual(auto().coversYears, [2026, 2027])
  assert.equal(auto().firstRenewalYear, 2028)
  assert.deepEqual(auto(2026).coversYears, [])
  assert.equal(auto(2026).firstRenewalYear, 2027)
  assert.deepEqual(auto(2026, 2027).coversYears, [])
  assert.equal(auto(2026, 2027).firstRenewalYear, 2028)
  assert.deepEqual(auto(2027).coversYears, [2026])
})

test('the welcome is specific to multi-year coverage and renewal copy follows the slider', () => {
  assert.match(offerText(offer('2026-10-01')), /2026.*2027.*velkommen i klubben/)
  assert.doesNotMatch(offerText(offer('2026-10-01', 2026)), /velkommen/)
  const preview = (years: number[], amount: number) =>
    renewalText(resolveMembershipOffer('2026-10-01', '10-01', new Set(years), 'subscription'), amount)
  assert.equal(preview([], 90), '90 kr. i dag. Næste betaling på 90 kr. i januar 2028, derefter 90 kr. hver januar.')
  assert.equal(preview([2026], 125), '0 kr. i dag. Første betaling på 125 kr. i januar 2027, derefter 125 kr. hver januar.')
  assert.equal(preview([2026, 2027], 90), '0 kr. i dag. Første betaling på 90 kr. i januar 2028, derefter 90 kr. hver januar.')
  assert.doesNotMatch(preview([], 125), /90 kr|1\. januar/)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isRenewalDate, membershipDate, nextMidnight, offerText, paymentCoverage, renewalDateOrDefault, resolveMembershipOffer,
} from './membershipOffer.ts'

const offer = (today: string, ...covered: number[]) =>
  resolveMembershipOffer(today, renewalDateOrDefault(undefined), new Set(covered))

test('annual cutoff must exist every year and defaults to 1 December', () => {
  for (const date of ['02-29', '04-31', '00-01', '01-00', '13-01', '1-1', '2026-10-01', null]) {
    assert.equal(isRenewalDate(date), false)
    assert.equal(renewalDateOrDefault(date), '12-01')
  }
  for (const date of ['01-01', '02-28', '10-31', '12-31']) assert.equal(renewalDateOrDefault(date), date)
})

test('one payment covers exactly the missing years before, on and after the cutoff', () => {
  assert.deepEqual(offer('2026-11-30').coversYears, [2026])
  assert.deepEqual(offer('2026-11-30', 2026).coversYears, [])
  assert.equal(offer('2026-11-30', 2026).nextRenewalDate, '2026-12-01')
  assert.deepEqual(offer('2026-12-01').coversYears, [2026, 2027])
  assert.deepEqual(offer('2026-12-31', 2026).coversYears, [2027])
  assert.deepEqual(offer('2026-12-31', 2027).coversYears, [2026])
  assert.deepEqual(offer('2026-12-31', 2026, 2027).coversYears, [])
  assert.equal(offer('2026-12-31', 2026, 2027).nextRenewalDate, '2027-12-01')
  assert.deepEqual(offer('2027-01-01', 2026).coversYears, [2027])
  assert.deepEqual(offer('2027-01-01', 2027).coversYears, [])
  assert.deepEqual(offer('2027-12-01', 2027).coversYears, [2028])
  assert.match(offerText(offer('2026-12-01')), /2026.*2027/)
  assert.match(offerText(offer('2026-12-01', 2026, 2027)), /1\. december 2027/)
})

test('custom summer cutoff, New Year and DST switches follow Copenhagen midnight', () => {
  for (const [before, after] of [
    ['2026-06-30T21:59:59.999Z', '2026-07-01'],
    ['2026-12-31T22:59:59.999Z', '2027-01-01'],
    ['2026-03-29T21:59:59.999Z', '2026-03-30'],
    ['2026-10-25T22:59:59.999Z', '2026-10-26'],
  ]) {
    const instant = new Date(before)
    assert.notEqual(membershipDate(instant), after)
    assert.equal(nextMidnight(instant), instant.getTime() + 1)
    assert.equal(membershipDate(new Date(nextMidnight(instant))), after)
  }
  const summer = (date: string) => resolveMembershipOffer(membershipDate(new Date(date)), '07-01', new Set())
  assert.deepEqual(summer('2026-06-30T21:59Z').coversYears, [2026])
  assert.deepEqual(summer('2026-06-30T22:00Z').coversYears, [2026, 2027])
})

test('legacy coverage is exact and never fills in gaps', () => {
  const coverage = paymentCoverage([{ coveredThroughYear: 2027 }, { coversYears: [2025] }, {}])
  assert.deepEqual(coverage.coveredYears, new Set([2025, 2027]))
  assert.equal(coverage.coveredThroughYear, 2027)
  assert.equal(paymentCoverage([]).coveredThroughYear, null)
})

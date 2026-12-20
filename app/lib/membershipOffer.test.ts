import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isRenewalDate, membershipDate, nextMidnight, offerText, renewalText, paymentCoverage, resolveMembershipOffer,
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
  assert.match(preview([], 90), /90 kr. nu.*januar 2028.*90 kr. for medlemsåret 2028/)
  assert.match(preview([2026], 125), /ikke noget ved tilmelding.*januar 2027.*125 kr. for medlemsåret 2027/)
  assert.match(preview([2026, 2027], 125), /januar 2028.*125 kr. for medlemsåret 2028/)
  assert.doesNotMatch(preview([], 125), /90 kr|1\. januar/)
})

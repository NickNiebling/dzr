import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveDefaultAmountDkk, validDefaultAmountDkk } from './membershipAmount.ts'

const range = { minAmountDkk: 20, maxAmountDkk: 200 }

test('keeps the previous default for memberships without a saved amount', () => {
  assert.equal(resolveDefaultAmountDkk(range), 50)
  assert.equal(resolveDefaultAmountDkk({ ...range, minAmountDkk: 80 }), 80)
})

test('accepts whole kroner including both ends of the range', () => {
  for (const amount of [20, 125, 200]) {
    assert.ok(validDefaultAmountDkk(amount, 20, 200))
    assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: amount }), amount)
  }
  for (const amount of [19, 201, 60.5, NaN]) {
    assert.equal(validDefaultAmountDkk(amount, 20, 200), false)
  }
})

test('keeps the slider within bounds after a range change', () => {
  assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: 250 }), 200)
  assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: 10 }), 20)
})

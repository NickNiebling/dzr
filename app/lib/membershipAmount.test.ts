import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveDefaultAmountDkk } from './membershipAmount.ts'

test('uses the saved amount or 50 DKK within the current range', () => {
  const range = { minAmountDkk: 20, maxAmountDkk: 200 }
  assert.equal(resolveDefaultAmountDkk(range), 50)
  assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: 125 }), 125)
  assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: 250 }), 200)
  assert.equal(resolveDefaultAmountDkk({ ...range, minAmountDkk: 80 }), 80)
})

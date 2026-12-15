import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveDefaultAmountDkk } from './membershipAmount.ts'

test('requires a saved amount within the current range', () => {
  const range = { minAmountDkk: 20, maxAmountDkk: 200 }
  assert.equal(resolveDefaultAmountDkk(range), null)
  assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: 125 }), 125)
  assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: 250 }), null)
  assert.equal(resolveDefaultAmountDkk({ ...range, defaultAmountDkk: 10 }), null)
})

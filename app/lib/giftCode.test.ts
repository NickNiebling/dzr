import assert from 'node:assert/strict'
import test from 'node:test'
import { checkGiftRedeemable, generateCardToken, generateGiftCode, isCardToken, normalizeGiftCode } from './giftCode.ts'

test('generated codes have the DZR format and normalize to themselves', () => {
  for (let i = 0; i < 200; i++) {
    const code = generateGiftCode()
    assert.match(code, /^DZR-[2-9A-Z]{4}-[2-9A-Z]{4}$/)
    assert.doesNotMatch(code.slice(4), /[01OILU]/)
    assert.equal(normalizeGiftCode(code), code)
  }
})

test('codes are read however the member types them', () => {
  assert.equal(normalizeGiftCode('dzr-7kq4-m2xh'), 'DZR-7KQ4-M2XH')
  assert.equal(normalizeGiftCode(' 7KQ4 M2XH '), 'DZR-7KQ4-M2XH')
  assert.equal(normalizeGiftCode('DZR7KQ4M2XH'), 'DZR-7KQ4-M2XH')
})

test('anything else is not a code', () => {
  assert.equal(normalizeGiftCode(''), '')
  assert.equal(normalizeGiftCode(null), '')
  assert.equal(normalizeGiftCode('DZR-7KQ4'), '')
  assert.equal(normalizeGiftCode('DZR-7KQ4-M2XH-AAAA'), '')
  assert.equal(normalizeGiftCode('DZR-0KQ4-M2XH'), '')
})

test('card tokens are 32 url-safe characters', () => {
  const token = generateCardToken()
  assert.equal(isCardToken(token), true)
  assert.equal(isCardToken('short'), false)
  assert.equal(isCardToken('../../../../../../../../etc/passwd'), false)
})

test('a gift for next year works for a new member and a member covered this year', () => {
  assert.deepEqual(checkGiftRedeemable([2027], new Set<number>([]), 2026), { ok: true })
  assert.deepEqual(checkGiftRedeemable([2027], new Set<number>([2026]), 2026), { ok: true })
})

test('a future payment does not prevent redeeming a gift for this year', () => {
  assert.deepEqual(checkGiftRedeemable([2026], new Set([2027]), 2026), { ok: true })
})

test('a member who already has the gift year keeps the code free', () => {
  assert.deepEqual(checkGiftRedeemable([2027], new Set<number>([2026, 2027]), 2026), { ok: false, reason: 'already_covered' })
  assert.deepEqual(checkGiftRedeemable([2026, 2027], new Set<number>([2026, 2027]), 2026), { ok: false, reason: 'already_covered' })
})

test('a gift whose years are over is expired', () => {
  assert.deepEqual(checkGiftRedeemable([2026], new Set<number>([]), 2027), { ok: false, reason: 'expired' })
  assert.deepEqual(checkGiftRedeemable([], new Set<number>([]), 2027), { ok: false, reason: 'expired' })
})

test('a two-year gift still counts for its remaining year', () => {
  assert.deepEqual(checkGiftRedeemable([2026, 2027], new Set<number>([]), 2027), { ok: true })
  assert.deepEqual(checkGiftRedeemable([2026, 2027], new Set<number>([2026]), 2027), { ok: true })
})

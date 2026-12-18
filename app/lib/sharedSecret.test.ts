import assert from 'node:assert/strict'
import test from 'node:test'
import { authorizationMatches, isVippsCallbackAuthorized, secretMatches, vippsCallbackToken } from './sharedSecret.ts'

test('a missing expected secret never matches', () => {
  assert.equal(secretMatches('anything', ''), false)
  assert.equal(secretMatches('', ''), false)
  assert.equal(secretMatches(undefined, undefined), false)
})

test('secrets must match exactly', () => {
  assert.equal(secretMatches('abc', 'abc'), true)
  assert.equal(secretMatches('abcd', 'abc'), false)
  assert.equal(secretMatches('ab', 'abc'), false)
})

test('accepts a bearer or bare authorization header', () => {
  assert.equal(authorizationMatches('Bearer s3cret', 's3cret'), true)
  assert.equal(authorizationMatches('bearer s3cret', 's3cret'), true)
  assert.equal(authorizationMatches('s3cret', 's3cret'), true)
  assert.equal(authorizationMatches('Bearer wrong', 's3cret'), false)
  assert.equal(authorizationMatches(null, 's3cret'), false)
})

test('the Vipps callback stays closed without its env var', () => {
  const saved = process.env.VIPPS_CALLBACK_TOKEN
  try {
    delete process.env.VIPPS_CALLBACK_TOKEN
    assert.equal(isVippsCallbackAuthorized('dzr-callback-token'), false)
    assert.throws(() => vippsCallbackToken())
    process.env.VIPPS_CALLBACK_TOKEN = 'tok'
    assert.equal(isVippsCallbackAuthorized('Bearer tok'), true)
    assert.equal(vippsCallbackToken(), 'tok')
  } finally {
    if (saved === undefined) delete process.env.VIPPS_CALLBACK_TOKEN
    else process.env.VIPPS_CALLBACK_TOKEN = saved
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { NextRequest } from 'next/server.js'
import { missingDiscordState } from './discordCallback.ts'

const callback = 'https://example.org/api/auth/callback/discord?code=a&state=b'

test('reject a Discord code callback without a state cookie', () => {
  assert.equal(missingDiscordState(new NextRequest(callback)), true)
})

test('leave both cookie formats to NextAuth, even for mismatched state', () => {
  for (const name of ['__Secure-next-auth.state', 'next-auth.state']) {
    const request = new NextRequest(callback, { headers: { cookie: name + '=different' } })
    assert.equal(missingDiscordState(request), false)
  }
})

test('leave provider errors and unrelated routes to NextAuth', () => {
  for (const url of [callback.replace('code=a', 'error=access_denied'), callback.replace('discord', 'other'), callback.split('&')[0]]) {
    assert.equal(missingDiscordState(new NextRequest(url)), false)
  }
})

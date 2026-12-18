import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Compares a secret from a request with the expected one in constant time.
 * A missing or empty expected secret never matches, so an unset env var keeps the route closed.
 */
export function secretMatches(provided: string | null | undefined, expected: string | null | undefined): boolean {
  const want = String(expected || '')
  const got = String(provided || '')
  if (!want || !got) return false
  // Hash both sides so lengths match and timingSafeEqual does not leak the length.
  const a = createHash('sha256').update(got).digest()
  const b = createHash('sha256').update(want).digest()
  return timingSafeEqual(a, b)
}

/** Accepts "Bearer <secret>" or the bare secret, as Vipps sends the callback token either way. */
export function authorizationMatches(header: string | null | undefined, expected: string | null | undefined): boolean {
  const value = String(header || '').trim()
  if (!value) return false
  const bearer = value.match(/^Bearer\s+(.+)$/i)
  return secretMatches(bearer ? bearer[1].trim() : value, expected)
}

/** The token Vipps sends back on callbacks. Throws when unset so no session is created with a guessable token. */
export function vippsCallbackToken(): string {
  const token = String(process.env.VIPPS_CALLBACK_TOKEN || '').trim()
  if (!token) throw new Error('VIPPS_CALLBACK_TOKEN is not set')
  return token
}

export function isVippsCallbackAuthorized(header: string | null | undefined): boolean {
  return authorizationMatches(header, process.env.VIPPS_CALLBACK_TOKEN?.trim())
}

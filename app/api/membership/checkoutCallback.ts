import { timingSafeEqual } from 'node:crypto'

function callbackToken() {
  const token = process.env.VIPPS_CALLBACK_TOKEN?.trim()
  return token && token !== 'dzr-callback-token' ? token : null
}

// Only send the secret to a configured HTTPS endpoint, including during local development.
export function callbackConfig(callbackUrl: string) {
  const callbackAuthorizationToken = callbackToken()
  if (!callbackAuthorizationToken || !URL.canParse(callbackUrl)) return null
  const url = new URL(callbackUrl)
  if (url.protocol !== 'https:' || url.username || url.password) return null
  return { callbackUrl, callbackAuthorizationToken }
}

// A callback is only a wake-up signal. Never accept payment evidence from its body.
export async function callbackReference(req: Request): Promise<string | null> {
  const token = callbackToken()
  if (!token) return null
  const header = req.headers.get('authorization') || ''
  const supplied = Buffer.from(header.replace(/^Bearer /i, ''))
  const expected = Buffer.from(token)
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null
  const body = await req.json().catch(() => null)
  return typeof body?.reference === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(body.reference)
    ? body.reference : null
}

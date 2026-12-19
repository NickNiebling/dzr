import type { NextRequest } from 'next/server'

// NextAuth v4 consumes the state cookie once. A replayed or expired
// callback without it cannot establish a session.
export function missingDiscordState({ nextUrl, cookies }: Pick<NextRequest, 'nextUrl' | 'cookies'>) {
  return nextUrl.pathname === '/api/auth/callback/discord'
    && nextUrl.searchParams.has('code')
    && nextUrl.searchParams.has('state')
    && !cookies.get('__Secure-next-auth.state')?.value
    && !cookies.get('next-auth.state')?.value
}

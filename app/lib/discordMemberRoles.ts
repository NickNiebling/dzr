import { captureMessage } from '@sentry/nextjs'
import { ADMIN_ROLE_ID, DISCORD_GUILD_ID_DEFAULT } from '@/app/lib/sharedConstants'

const DISCORD_GUILD_ID = (process.env.DISCORD_GUILD_ID || DISCORD_GUILD_ID_DEFAULT) as string

const pending = new Map<string, Promise<string[] | null>>()
let limitedUntil = 0
let bucketReset = 0
const MAX_WAIT_MS = 1500

/** Guild roles for a member, read with the bot token. [] if not in the guild, null if Discord could not answer. */
export async function fetchMemberRolesViaBot(discordId: string, source: "login" | "admin" = "login"): Promise<string[] | null> {
  const botToken = String(process.env.DISCORD_BOT_TOKEN || '').trim()
  if (!botToken || !discordId) return null
  const active = pending.get(discordId)
  if (active) return active
  if (Date.now() < limitedUntil) return null
  const lookup = readRoles(discordId, botToken, source).catch(error => {
    const timeout = error?.name === 'TimeoutError'
    const kind = timeout ? 'timeout' : error instanceof SyntaxError ? 'invalid-json' : 'request'
    captureMessage(timeout ? 'Discord member lookup timed out' : 'Discord member lookup failed', { level: timeout ? 'warning' : 'error', extra: { kind } })
    return null
  }).finally(() => pending.delete(discordId))
  pending.set(discordId, lookup)
  return lookup
}

async function readRoles(discordId: string, botToken: string, lookup: string): Promise<string[] | null> {
  const deadline = Date.now() + MAX_WAIT_MS
  const wait = bucketReset - Date.now()
  if (wait > MAX_WAIT_MS) return null
  if (wait > 0) {
    await new Promise(resolve => setTimeout(resolve, wait))
    if (Date.now() < Math.max(bucketReset, limitedUntil)) return null
  }
  const request = () => fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/${discordId}`, {
    // An explicit signal opts out of Next's request memoization on retry.
    signal: AbortSignal.timeout(5000), cache: 'no-store',
    headers: { Authorization: `Bot ${botToken}` },
  })
  let res = await request()
  for (let attempt = 0; res.status === 429; attempt++) {
    // All member requests here share one guild and bot. Discord specifies seconds.
    let seconds = Number(res.headers.get('Retry-After'))
    if (!(seconds > 0)) {
      const body = await res.json().catch(() => null)
      seconds = Number(body?.retry_after)
    }
    const delay = seconds > 0 && Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : 1000
    limitedUntil = Math.max(limitedUntil, Date.now() + delay)
    const retry = attempt === 0 && limitedUntil <= deadline
    captureMessage('Discord member lookup rate limited', {
      level: 'warning',
      tags: { lookup },
      extra: { status: 429, attempt: attempt + 1, retryAfterMs: delay, action: retry ? 'wait' : 'defer' },
    })
    if (!retry) return null
    await new Promise(resolve => setTimeout(resolve, delay))
    if (Date.now() < Math.max(bucketReset, limitedUntil)) return null
    res = await request()
    captureMessage('Discord member lookup retry completed', {
      level: res.ok || res.status === 404 ? 'info' : 'warning',
      tags: { lookup, outcome: res.ok || res.status === 404 ? 'answered' : 'failed' },
      extra: { status: res.status },
    })
  }
  // The final successful request in a bucket also tells us when it resets.
  if (res.ok && res.headers.get('X-RateLimit-Remaining') === '0') {
    const reset = Number(res.headers.get('X-RateLimit-Reset-After'))
    if (reset > 0 && reset <= 86400) bucketReset = Math.max(bucketReset, Date.now() + Math.ceil(reset * 1000))
  }
  if (res.status === 404) return []
  if (!res.ok) {
    console.error(`[auth] bot member lookup failed status=${res.status}`)
    return null
  }
  const data = await res.json()
  return Array.isArray(data?.roles) ? data.roles : []
}

const ADMIN_CHECK_TTL_MS = 5 * 60 * 1000
const adminChecks = new Map<string, { admin: boolean; at: number }>()

/**
 * The login token sets isAdmin once, and the session lasts up to 30 days.
 * This rechecks the Admin role on Discord (cached 5 minutes), so removing the role takes effect quickly.
 * On outage, keep the last confirmed decision if available. A stale token must not restore a revoked role.
 */
export async function isAdminNow(token: unknown): Promise<boolean> {
  const t = (token || {}) as { isAdmin?: unknown; discordId?: unknown }
  if (!t.isAdmin) return false
  const discordId = String(t.discordId || '').trim()
  if (!discordId) return false

  const cached = adminChecks.get(discordId)
  if (cached && Date.now() - cached.at < ADMIN_CHECK_TTL_MS) return cached.admin

  const roles = await fetchMemberRolesViaBot(discordId, 'admin').catch(() => null)
  if (roles === null) return cached?.admin ?? true
  const admin = roles.includes(ADMIN_ROLE_ID)
  adminChecks.set(discordId, { admin, at: Date.now() })
  return admin
}

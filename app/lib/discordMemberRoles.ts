import { ADMIN_ROLE_ID, DISCORD_GUILD_ID_DEFAULT } from '@/app/lib/sharedConstants'

const DISCORD_GUILD_ID = (process.env.DISCORD_GUILD_ID || DISCORD_GUILD_ID_DEFAULT) as string

const pending = new Map<string, Promise<string[] | null>>()
let limitedUntil = 0

/** Guild roles for a member, read with the bot token. [] if not in the guild, null if Discord could not answer. */
export async function fetchMemberRolesViaBot(discordId: string): Promise<string[] | null> {
  const botToken = String(process.env.DISCORD_BOT_TOKEN || '').trim()
  if (!botToken || !discordId) return null
  const active = pending.get(discordId)
  if (active) return active
  if (Date.now() < limitedUntil) return null
  const lookup = readRoles(discordId, botToken).finally(() => pending.delete(discordId))
  pending.set(discordId, lookup)
  return lookup
}

async function readRoles(discordId: string, botToken: string): Promise<string[] | null> {
  const request = () => fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/${discordId}`, {
    headers: { Authorization: `Bot ${botToken}` },
  })
  let res = await request()
  for (let attempt = 0; res.status === 429; attempt++) {
    // All member requests here share one guild and bot. Discord specifies seconds.
    const seconds = Number(res.headers.get('Retry-After'))
    const delay = seconds > 0 && Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : 1000
    limitedUntil = Math.max(limitedUntil, Date.now() + delay)
    if (attempt || delay > 500) break
    await new Promise(resolve => setTimeout(resolve, delay))
    if (Date.now() < limitedUntil) break
    res = await request()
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
 * If Discord cannot be reached, the token decides, so a Discord outage does not lock admins out.
 */
export async function isAdminNow(token: unknown): Promise<boolean> {
  const t = (token || {}) as { isAdmin?: unknown; discordId?: unknown }
  if (!t.isAdmin) return false
  const discordId = String(t.discordId || '').trim()
  if (!discordId) return false

  const cached = adminChecks.get(discordId)
  if (cached && Date.now() - cached.at < ADMIN_CHECK_TTL_MS) return cached.admin

  const roles = await fetchMemberRolesViaBot(discordId).catch(() => null)
  if (roles === null) return true
  const admin = roles.includes(ADMIN_ROLE_ID)
  adminChecks.set(discordId, { admin, at: Date.now() })
  return admin
}

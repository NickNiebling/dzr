/**
 * Posts a message to a Discord channel as the site bot.
 * Server code calls this directly. Never expose it through a route without an auth check.
 */
export type ChannelMessage = {
  channelId: string
  content: string
  userIds?: string[]
  roleIds?: string[]
  mentionEveryone?: boolean
}

export type ChannelMessageResult =
  | { ok: true; message: unknown }
  | { ok: false; status: number; error: unknown }

const SNOWFLAKE = /^\d{5,25}$/

export function isSnowflake(value: unknown): value is string {
  return typeof value === 'string' && SNOWFLAKE.test(value)
}

function snowflakes(values: unknown, max: number): string[] {
  if (!Array.isArray(values)) return []
  return values.filter(isSnowflake).slice(0, max)
}

export async function postDiscordChannelMessage(msg: ChannelMessage): Promise<ChannelMessageResult> {
  const botToken = process.env.DISCORD_BOT_TOKEN
  if (!botToken) return { ok: false, status: 500, error: 'DISCORD_BOT_TOKEN is not set' }
  if (!isSnowflake(msg.channelId)) return { ok: false, status: 400, error: 'Invalid channel ID' }

  const content = String(msg.content || '').slice(0, 2000)
  if (!content.trim()) return { ok: false, status: 400, error: 'Message content is required' }

  const payload = {
    content,
    allowed_mentions: {
      parse: msg.mentionEveryone ? ['everyone'] : [],
      users: snowflakes(msg.userIds, 100),
      roles: snowflakes(msg.roleIds, 100),
      replied_user: false,
    },
  }

  const res = await fetch(`https://discord.com/api/v10/channels/${msg.channelId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) return { ok: false, status: res.status, error: data }
  return { ok: true, message: data }
}

// Edge-safe: middleware imports this, so it must not pull in Node-only modules.

/**
 * The Zwift event editor is limited to one Discord account, not every admin.
 * A missing env var keeps it closed.
 */
export function isEventEditor(token: { discordId?: unknown } | null | undefined): boolean {
  const allowed = String(process.env.ZWIFT_EVENT_EDITOR_DISCORD_ID || '').trim()
  if (!allowed || !token) return false
  return String(token.discordId || '').trim() === allowed
}

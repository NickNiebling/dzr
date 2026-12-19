import { getToken } from 'next-auth/jwt'
import { NextResponse } from 'next/server'
import { authorizationMatches } from '@/app/lib/sharedSecret'
import { isAdminNow } from '@/app/lib/discordMemberRoles'
import { isEventEditor } from '@/app/lib/eventEditor'

export { isEventEditor }

export async function requireAdmin(req: Request) {
  const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET })
  if (!token) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  if (!(await isAdminNow(token))) {
    return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  }
  return { token }
}

export async function requireEventEditor(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth
  if (!isEventEditor(auth.token as { discordId?: unknown })) {
    return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  }
  return auth
}

/**
 * For routes a scheduler may call: a signed-in admin, or `Authorization: Bearer <WEEKLY_SERIES_CRON_SECRET>`.
 * A missing env var leaves only the admin path open.
 */
export async function requireAdminOrCron(req: Request) {
  if (authorizationMatches(req.headers.get('authorization'), process.env.WEEKLY_SERIES_CRON_SECRET?.trim())) {
    return { cron: true as const }
  }
  return requireAdmin(req)
}

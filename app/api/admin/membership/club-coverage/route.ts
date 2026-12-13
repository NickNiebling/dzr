import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { listGuildMembers } from '@/app/api/admin/_lib/discord'
import { membershipHistory } from '@/app/api/admin/_lib/membershipHistory'
import { clubRoleCoverage } from '@/app/lib/clubRoleCoverage'
import { COLLECTIONS } from '@/app/lib/sharedConstants'
import { adminDb } from '@/app/utils/firebaseAdminConfig'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error

  const settings = await adminDb.collection(COLLECTIONS.systemSettings).doc('global').get()
  const clubRoleId = String(settings.data()?.membership?.clubMemberRoleId || '').trim()
  if (!clubRoleId) return NextResponse.json({ error: 'Club Member Role ID not configured' }, { status: 400 })

  const [{ payments }, guild] = await Promise.all([membershipHistory(), listGuildMembers(5000)])
  if (!guild.length) return NextResponse.json({ error: 'Could not load Discord server members' }, { status: 502 })

  const members = guild.filter((m: any) => m?.user?.id && !m.user.bot).map((m: any) => ({
    id: String(m.user.id),
    name: String(m.nick || m.user.global_name || m.user.username || m.user.id),
    roleIds: (m.roles || []).map(String),
  }))
  return NextResponse.json(clubRoleCoverage(payments, members, clubRoleId, new Date().getUTCFullYear()))
}

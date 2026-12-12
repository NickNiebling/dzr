import { matchingAccount, readDemographics } from '@/app/api/admin/_lib/memberDemographics'
import { parseZwiftId } from '@/app/lib/zwiftId'
import { membershipHistory } from '@/app/api/admin/_lib/membershipHistory'
import { memberAge, payingMembers } from '@/app/lib/difReport'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { COLLECTIONS, COMMUNITY_MEMBER_ROLE_ID } from '@/app/lib/sharedConstants'
import { listGuildMembers } from '@/app/api/admin/_lib/discord'

async function memberRows(paying: ReturnType<typeof payingMembers>, zwiftIds: Map<string, string>) {
  const members = paying.map(member => ({ ...member, zwiftId: zwiftIds.get(member.id) || member.zwiftId }))
  const ids = members.filter(member => parseZwiftId(member.zwiftId)).map(member => member.id)
  const stored = await readDemographics(ids)
  return members.map(member => {
    const account = matchingAccount(stored.get(member.id), parseZwiftId(member.zwiftId))
    const { birthYear, estimated, ageGroup } = memberAge(account)
    return { ...member, birthYear, estimated, ageGroup, gender: account?.gender ?? null }
  })
}

export type MemberRow = Awaited<ReturnType<typeof memberRows>>[number]

export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const url = new URL(req.url)
  const type = url.searchParams.get('type') || 'all'
  const users = adminDb.collection(COLLECTIONS.users).select('discordId', 'zwiftId').limit(100000).get()
    .then(({ docs }) => new Map(docs.map(doc => [
      String(doc.get('discordId') || doc.id), String(doc.get('zwiftId') || '').trim(),
    ])))
  if (type === 'paying') {
    const [zwiftIds, { payments, memberships }] = await Promise.all([
      users, membershipHistory('fullName', 'zwiftId'),
    ])
    const members = await memberRows(payingMembers(payments, memberships), zwiftIds)
    return NextResponse.json({ members, total: members.length })
  }
  const [zwiftIds, members] = await Promise.all([users, listGuildMembers(5000)])
  const companion = new Set((await adminDb.collection(COLLECTIONS.companionClubMembers).listDocuments()).map((d) => d.id))
  const zp = new Set((await adminDb.collection(COLLECTIONS.zwiftpowerClubMembers).listDocuments()).map((d) => d.id))

  const out = members.map((m: any) => {
    const discordID = String(m.user?.id || '')
    const role_ids = (m.roles || []).map(String)
    const zwiftId = zwiftIds.get(discordID) || ''
    const isBot = Boolean(m.user?.bot)
    return {
      discordID,
      username: m.user?.username || '',
      displayName: m.nick || m.user?.global_name || m.user?.username || '',
      avatar: m.user?.avatar || null,
      bot: isBot,
      role_ids,
      zwiftId,
      has_member_role: role_ids.includes(COMMUNITY_MEMBER_ROLE_ID),
      in_companion: zwiftId ? companion.has(zwiftId) : false,
      in_zwiftpower: zwiftId ? zp.has(zwiftId) : false,
    }
  })
  const filtered = type === 'linked'
    ? out.filter((m) => m.zwiftId)
    : type === 'unlinked'
      ? out.filter((m) => !m.zwiftId)
      : out
  return NextResponse.json({ members: filtered, total: filtered.length })
}

export async function POST(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const body = await req.json().catch(() => ({}))
  const discordId = String(body.discordId || '').trim()
  const zwiftId = String(body.zwiftId || '').trim()
  if (!discordId || !zwiftId) return NextResponse.json({ error: 'discordId and zwiftId required' }, { status: 400 })
  await adminDb.collection(COLLECTIONS.users).doc(discordId).set({
    discordId,
    zwiftId,
    updatedAt: new Date().toISOString(),
  }, { merge: true })
  return NextResponse.json({ ok: true })
}

import { paymentCoverage } from '@/app/lib/membershipOffer'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { COLLECTIONS } from '@/app/lib/sharedConstants'
import { botHeaders, guildId } from '@/app/api/admin/_lib/discord'

export async function POST(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const settings = await adminDb.collection(COLLECTIONS.systemSettings).doc('global').get()
  const roleId = String(settings.data()?.membership?.clubMemberRoleId || '').trim()
  if (!roleId) return NextResponse.json({ error: 'Club Member Role ID not configured' }, { status: 400 })

  // A payment may finish while the bulk reconciliation is processing other members.
  const members = adminDb.collection(COLLECTIONS.memberships)
  const snapshot = await members.select('userId').get()
  const versions = new Map(snapshot.docs.map(d => [String(d.data().userId || d.id).trim(), d.updateTime]))
  const paymentsSnap = await adminDb.collection(COLLECTIONS.payments)
    .where('status', '==', 'succeeded').select('userId', 'coversYears', 'coveredThroughYear').get()
  const byUser = new Map<string, FirebaseFirestore.DocumentData[]>()
  for (const doc of paymentsSnap.docs) {
    const payment = doc.data()
    const userId = String(payment.userId || '').trim()
    if (!userId) continue
    const payments = byUser.get(userId) ?? []
    payments.push(payment)
    byUser.set(userId, payments)
  }

  const userIds = new Set([...versions.keys(), ...byUser.keys()])
  const result = { updated_memberships: 0, roles_added: 0, roles_removed: 0, errors: 0, total_users: userIds.size }
  const headers = botHeaders()
  const gid = guildId()

  for (const uid of userIds) {
    if (!uid) continue
    const { currentStatus, coveredYears, coveredThroughYear } = paymentCoverage(byUser.get(uid) ?? [])
    try {
      const data = {
        userId: uid, currentStatus, coveredYears: [...coveredYears].sort(), coveredThroughYear,
        updatedAt: new Date().toISOString(),
      }
      const lastUpdateTime = versions.get(uid)
      if (lastUpdateTime) await members.doc(uid).update(data, { lastUpdateTime })
      else await members.doc(uid).create(data)
      result.updated_memberships += 1
    } catch {
      result.errors += 1
      continue
    }
    try {
      const url = `https://discord.com/api/v10/guilds/${gid}/members/${uid}/roles/${roleId}`
      if (currentStatus === 'club') {
        const r = await fetch(url, { method: 'PUT', headers })
        if (r.ok) result.roles_added += 1
        else if (![403, 404].includes(r.status)) result.errors += 1
      } else {
        const r = await fetch(url, { method: 'DELETE', headers })
        if ([200, 202, 204, 404].includes(r.status)) result.roles_removed += 1
        else result.errors += 1
      }
    } catch {
      result.errors += 1
    }
  }

  return NextResponse.json(result)
}

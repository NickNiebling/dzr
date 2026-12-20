import { resolveDefaultAmountDkk } from '@/app/lib/membershipAmount'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { isRenewalDate, renewalDateOrDefault } from '@/app/lib/membershipOffer'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { COLLECTIONS } from '@/app/lib/sharedConstants'

export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const doc = await adminDb.collection(COLLECTIONS.systemSettings).doc('global').get()
  const membership = (doc.exists ? doc.data()?.membership : {}) || {}
  return NextResponse.json({
    minAmountDkk: membership.minAmountDkk ?? null,
    maxAmountDkk: membership.maxAmountDkk ?? null,
    defaultAmountDkk: resolveDefaultAmountDkk(membership),
    clubMemberRoleId: String(membership.clubMemberRoleId || ''),
    renewalDate: renewalDateOrDefault(membership.renewalDate),
    serverTime: Date.now(),
  })
}

export async function POST(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const data = await req.json().catch(() => ({}))
  const minAmountDkk = Number(data.minAmountDkk)
  const maxAmountDkk = Number(data.maxAmountDkk)
  if (!(minAmountDkk > 0) || !(maxAmountDkk > 0) || minAmountDkk > maxAmountDkk) {
    return NextResponse.json({ error: 'Invalid amount range' }, { status: 400 })
  }

  const defaultAmountDkk = resolveDefaultAmountDkk(data)
  if (defaultAmountDkk == null) {
    return NextResponse.json({ error: 'Default must be whole DKK within the amount range' }, { status: 400 })
  }

  const ref = adminDb.collection(COLLECTIONS.systemSettings).doc('global')
  const existingSnap = await ref.get()
  const existing = (existingSnap.exists ? existingSnap.data()?.membership : {}) || {}
  const incomingRole = String(data.clubMemberRoleId ?? '').trim()
  const existingRole = String(existing.clubMemberRoleId || '').trim()
  const clubMemberRoleId = incomingRole || existingRole
  const patch: Record<string, unknown> = {
    'membership.minAmountDkk': minAmountDkk,
    'membership.maxAmountDkk': maxAmountDkk,
    'membership.defaultAmountDkk': defaultAmountDkk,
    'membership.clubMemberRoleId': clubMemberRoleId,
    'membership.updatedAt': new Date().toISOString(),
  }
  if (data.renewalDate !== undefined) {
    if (!isRenewalDate(data.renewalDate)) {
      return NextResponse.json({ error: 'Choose a valid annual date (MM-DD)' }, { status: 400 })
    }
    patch['membership.renewalDate'] = data.renewalDate
  }
  await ref.update(patch)
  return NextResponse.json({ success: true, clubMemberRoleId })
}

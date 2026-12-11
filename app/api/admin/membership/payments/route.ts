import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { COLLECTIONS } from '@/app/lib/sharedConstants'

function parseDate(value: unknown): Date | null {
  if (value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    value = value.toDate()
  }
  const date = value instanceof Date ? value : typeof value === 'string' || typeof value === 'number' ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? date : null
}

async function userLookups() {
  const users = await adminDb.collection(COLLECTIONS.users).get()
  const discordToZwift: Record<string, string> = {}
  const discordToEmail: Record<string, string> = {}
  users.docs.forEach((d) => {
    const u = d.data() || {}
    const did = String(u.discordId || d.id).trim()
    const zid = String(u.zwiftId || '').trim()
    const em = String(u.email || '').trim()
    if (did && zid) discordToZwift[did] = zid
    if (did && em) discordToEmail[did] = em
  })
  return { discordToZwift, discordToEmail }
}

function enrich(p: any, lookups: { discordToZwift: Record<string, string>; discordToEmail: Record<string, string> }) {
  const uid = String(p.userId || '').trim()
  const did = String(p.discordId || uid).trim()
  const provider = String(p.paymentProvider || '').trim().toLowerCase() || 'unknown'
  const vipps = p.vipps || {}
  const checkout = p.checkout || {}
  const createdAt = parseDate(p.createdAt)
  const paidAt = parseDate(p.paidAt)
  let providerState = String(p.status || '').toUpperCase()
  let providerRef = String(p.id || '')
  if (provider === 'vipps-checkout') {
    providerState = String(checkout.state || p.status || '').toUpperCase()
    providerRef = String(checkout.reference || p.id || '')
  } else if (provider === 'vipps') {
    providerState = String(vipps.state || p.status || '').toUpperCase()
    providerRef = String(vipps.reference || p.id || '')
  }
  return {
    ...p,
    discordId: did,
    zwiftId: lookups.discordToZwift[did] || String(p.zwiftId || '').trim(),
    userEmail: String(p.userEmail || '').trim() || lookups.discordToEmail[did] || '',
    paymentDate: createdAt ?? paidAt ?? parseDate(p.updatedAt),
    paymentYear: (paidAt ?? createdAt)?.getUTCFullYear() ?? null,
    provider,
    providerState,
    providerRef,
  }
}

export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const url = new URL(req.url)
  const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase()
  const [snap, lookups] = await Promise.all([
    adminDb.collection(COLLECTIONS.payments).get(),
    userLookups(),
  ])
  let payments = snap.docs.map((d) => enrich({ id: d.id, ...d.data() }, lookups))
  if (statusFilter) payments = payments.filter((p) => String(p.status || '').toLowerCase() === statusFilter)
  payments.sort((a, b) => (b.paymentDate?.getTime() ?? 0) - (a.paymentDate?.getTime() ?? 0))
  return NextResponse.json({ payments })
}

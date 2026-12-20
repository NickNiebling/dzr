import { resolveDefaultAmountDkk } from '@/app/lib/membershipAmount'
import { NextResponse } from 'next/server'
import { membershipDate, renewalDateOrDefault, resolveMembershipOffer } from '@/app/lib/membershipOffer'
import { adminDb } from '@/app/utils/firebaseAdminConfig'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const doc = await adminDb.collection('system_settings').doc('global').get()
    const base = (doc.exists ? doc.data() : {}) as any
    const membership = base?.membership || {}
    const now = new Date()
    const renewalDate = renewalDateOrDefault(membership.renewalDate)
    const { coversYears } = resolveMembershipOffer(membershipDate(now), renewalDate, new Set())
    const out = {
      minAmountDkk: Number(membership?.minAmountDkk ?? 10),
      maxAmountDkk: Number(membership?.maxAmountDkk ?? 100),
      defaultAmountDkk: resolveDefaultAmountDkk(membership),
      clubMemberRoleId: typeof membership?.clubMemberRoleId === 'string' ? membership.clubMemberRoleId : '',
      renewalDate,
      serverTime: now.getTime(),
      // The Discord bot reads the signup years from this public field.
      paymentOptions: [{ id: 'signup', label: coversYears.join('/'), coversYears }],
    }
    return NextResponse.json(out, { status: 200 })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load settings' }, { status: 500 })
  }
}



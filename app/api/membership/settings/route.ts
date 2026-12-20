import { readMembershipSettings } from '@/app/api/membership/membershipSettings'
import { resolveDefaultAmountDkk } from '@/app/lib/membershipAmount'
import { NextResponse } from 'next/server'
import { membershipDate, resolveMembershipOffer } from '@/app/lib/membershipOffer'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const membership = await readMembershipSettings()
    const { renewalDate } = membership
    const now = new Date()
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



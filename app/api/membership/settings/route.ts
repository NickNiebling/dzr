import { readMembershipSettings, signupOption } from '@/app/api/membership/membershipSettings'
import { resolveDefaultAmountDkk } from '@/app/lib/membershipAmount'
import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const membership = await readMembershipSettings()
    const { renewalDate } = membership
    const now = new Date()
    const out = {
      minAmountDkk: Number(membership?.minAmountDkk ?? 10),
      maxAmountDkk: Number(membership?.maxAmountDkk ?? 100),
      defaultAmountDkk: resolveDefaultAmountDkk(membership),
      clubMemberRoleId: typeof membership?.clubMemberRoleId === 'string' ? membership.clubMemberRoleId : '',
      renewalDate,
      serverTime: now.getTime(),
      // The Discord bot reads the signup years from this public field.
      paymentOptions: [signupOption(renewalDate, now)],
    }
    return NextResponse.json(out, { status: 200 })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load settings' }, { status: 500 })
  }
}



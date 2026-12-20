import { readMembershipCoverage } from '@/app/api/membership/coverage'
import { membershipDate } from '@/app/lib/membershipOffer'
import { NextResponse } from 'next/server'
import { adminDb } from '@/app/utils/firebaseAdminConfig'
import { getOnboardingSessionFromRequest } from '@/app/api/onboarding/_lib/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(req: Request) {
  try {
    const onboarding = await getOnboardingSessionFromRequest(req)
    if (!onboarding) return NextResponse.json({ error: 'Missing onboarding session' }, { status: 401 })

    const discordId = String(onboarding.session.discordId || '').trim()
    if (!discordId) {
      return NextResponse.json({
        membershipAlreadyPaid: false,
        coveredYears: [],
        coveredThroughYear: null,
        zwiftId: null,
      }, { status: 200 })
    }

    const [{ coveredYears, coveredThroughYear }, userSnap] = await Promise.all([
      readMembershipCoverage(discordId),
      adminDb.collection('users').doc(discordId).get(),
    ])
    const user = userSnap.data()
    const membershipAlreadyPaid = coveredYears.has(Number(membershipDate().slice(0, 4)))

    const zwiftId = user?.zwiftId != null ? String(user.zwiftId) : null

    return NextResponse.json({
      membershipAlreadyPaid,
      coveredYears: [...coveredYears],
      coveredThroughYear,
      zwiftId,
    }, { status: 200 })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load onboarding status' }, { status: 500 })
  }
}

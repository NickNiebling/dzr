import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { getOnboardingSessionFromRequest, updateOnboardingSession } from '@/app/api/onboarding/_lib/session'
import { redeemGift, REDEEM_MESSAGES } from '@/app/lib/giftMembership'
import { syncMemberRoleOnLogin } from '@/app/utils/discordRoleSync'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Use a gift code in place of paying, on step 2 of /join. */
export async function POST(req: Request) {
  try {
    const onboarding = await getOnboardingSessionFromRequest(req)
    if (!onboarding) return NextResponse.json({ error: 'Missing onboarding session' }, { status: 401 })
    const discordId = String(onboarding.session.discordId || '').trim()
    if (!onboarding.session.steps?.discordLinked || !discordId) {
      return NextResponse.json({ error: 'Log ind med Discord først' }, { status: 400 })
    }

    const body = await req.json().catch(() => ({} as any))
    const result = await redeemGift({ code: String(body?.code || ''), userId: discordId, source: 'onboarding-gift' })
    if (result.status !== 'redeemed') {
      return NextResponse.json({ error: REDEEM_MESSAGES[result.status], status: result.status }, { status: 409 })
    }

    const memberRoleSync = await syncMemberRoleOnLogin({ userId: discordId, source: 'onboarding-gift' })
    const steps = onboarding.session.steps || {}
    await updateOnboardingSession(onboarding.sessionId, {
      steps: {
        discordLinked: Boolean(steps.discordLinked),
        paymentSucceeded: true,
        zwiftLinked: Boolean(steps.zwiftLinked),
      },
      paymentSucceededAt: new Date().toISOString(),
      paymentReference: result.paymentId,
      memberRoleSync,
    })
    return NextResponse.json({ status: 'redeemed', coveredThroughYear: result.coveredThroughYear }, { status: 200 })
  } catch {
    reportRecurringError('gift.redeem.onboarding', 'Gift redeem in onboarding failed')
    return NextResponse.json({ error: 'Kunne ikke indløse gavekortet. Prøv igen.' }, { status: 500 })
  }
}

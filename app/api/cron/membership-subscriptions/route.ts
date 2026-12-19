import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server'
import { requireAdminOrCron } from '@/app/api/admin/_lib/auth'
import { syncAllSubscriptions } from '@/app/lib/membershipSubscription'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
// syncAllSubscriptions stops itself after 40 s and leaves the rest to the next run.
export const maxDuration = 60

/**
 * Brings every annual subscription up to date with Vipps: activations, yearly charges due
 * 1 January, captures and cancellations. Called by the Discord bot every half hour; an admin
 * can also call it. Returns what changed so the bot can report it in the admin channel.
 */
export async function POST(req: Request) {
  const auth = await requireAdminOrCron(req)
  if ('error' in auth && auth.error) return auth.error
  try {
    return NextResponse.json(await syncAllSubscriptions(), { status: 200 })
  } catch {
    reportRecurringError('subscription.cron', 'Membership subscription job failed')
    return NextResponse.json({ error: 'Subscription sync failed' }, { status: 500 })
  }
}

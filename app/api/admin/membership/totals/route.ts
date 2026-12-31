import { membershipReport } from '@/app/api/admin/_lib/membershipHistory'
import { yearlyTotals } from '@/app/lib/difReport'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/app/api/admin/_lib/auth'

export async function GET(req: Request) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error
  const { payments, members, now } = await membershipReport('amountDkk')
  return NextResponse.json({ totals: yearlyTotals(payments, members, now) })
}

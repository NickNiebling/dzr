import { paymentYears } from '../../packages/shared/paymentYears.js'

type PaymentRecord = Record<string, unknown>
export type GuildMember = { id: string; name: string; roleIds: string[] }

export type CoverageMember = { discordId: string; name: string; coveredYears: number[] }

export type ClubRoleCoverage = {
  year: number
  roleHolders: number
  /** Club role, but no payment covering `year`. */
  withoutCurrentYear: {
    /** Paid only for later years, e.g. bought next year's membership. */
    futureOnly: CoverageMember[]
    /** Paid only for earlier years. */
    lapsed: CoverageMember[]
    /** No successful payment at all. */
    neverPaid: CoverageMember[]
  }
  /** Paid for `year` and in the server, but without the club role. */
  paidWithoutRole: CoverageMember[]
}

export function clubRoleCoverage(
  payments: PaymentRecord[],
  guildMembers: GuildMember[],
  clubRoleId: string,
  year: number,
): ClubRoleCoverage {
  const yearsByUser = new Map<string, Set<number>>()
  for (const payment of payments) {
    if (String(payment.status ?? '').trim().toLowerCase() !== 'succeeded') continue
    const id = String(payment.userId || payment.discordId || '').trim()
    if (!id) continue
    const years = yearsByUser.get(id) ?? new Set<number>()
    for (const covered of paymentYears(payment)) years.add(covered)
    yearsByUser.set(id, years)
  }

  const result: ClubRoleCoverage = {
    year,
    roleHolders: 0,
    withoutCurrentYear: { futureOnly: [], lapsed: [], neverPaid: [] },
    paidWithoutRole: [],
  }
  for (const member of guildMembers) {
    const years = [...(yearsByUser.get(member.id) ?? [])].sort((a, b) => a - b)
    const row = { discordId: member.id, name: member.name, coveredYears: years }
    const paidThisYear = years.includes(year)
    if (!member.roleIds.includes(clubRoleId)) {
      if (paidThisYear) result.paidWithoutRole.push(row)
      continue
    }
    result.roleHolders++
    if (paidThisYear) continue
    const bucket = !years.length ? 'neverPaid' : years.some(covered => covered > year) ? 'futureOnly' : 'lapsed'
    result.withoutCurrentYear[bucket].push(row)
  }
  return result
}

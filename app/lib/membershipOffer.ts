const calendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function membershipDate(now = new Date()) {
  return calendar.format(now)
}

// Midnight in Copenhagen falls at 22:00 or 23:00 UTC on the preceding date.
// Check the local date at 22:00 so DST changes earlier in the day are included.
export function nextMidnight(now: Date) {
  const today = membershipDate(now)
  const summer = Date.parse(today + 'T22:00:00Z')
  return membershipDate(new Date(summer)) === today ? summer + 3600000 : summer
}

export function daysInMonth(month: number) {
  // A recurring date must exist in non-leap years too.
  return new Date(Date.UTC(2025, month, 0)).getUTCDate()
}

export function isRenewalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{2}-\d{2}$/.test(value)) return false
  const [month, day] = value.split('-').map(Number)
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(month)
}

/** Only explicit years count. A legacy record can identify just its final year. */
export function paymentCoverage(payments: { coversYears?: unknown; coveredThroughYear?: unknown }[]) {
  const coveredYears = new Set<number>()
  for (const payment of payments) {
    const years = Array.isArray(payment.coversYears) && payment.coversYears.length
      ? payment.coversYears
      : [payment.coveredThroughYear]
    for (const year of years) {
      if (typeof year === 'number' && Number.isInteger(year) && year >= 2000 && year <= 2100) coveredYears.add(year)
    }
  }
  return { coveredYears, coveredThroughYear: coveredYears.size ? Math.max(...coveredYears) : null }
}

/** ISO calendar dates in Denmark. Offer only the missing part of the current window. */
export function resolveMembershipOffer(
  today: string,
  renewalDate: string,
  coveredYears: ReadonlySet<number>,
  mode: 'checkout' | 'subscription' = 'checkout',
) {
  const year = Number(today.slice(0, 4))
  const renewalOpen = today.slice(5) >= renewalDate
  const availableYears = renewalOpen ? [year, year + 1] : [year]
  // Members covered this year can authorize future charges even when early renewal is open.
  const deferCharge = mode === 'subscription' && coveredYears.has(year)
  const coversYears = deferCharge ? [] : availableYears.filter(y => !coveredYears.has(y))
  // Skip years already paid in advance, including historical multi-year grants.
  let through = year
  while (coveredYears.has(through + 1)) through++
  return {
    year,
    coversYears,
    renewalOpen,
    firstRenewalYear: Math.max(through, ...coversYears, ...coveredYears) + 1,
    nextRenewalDate: coversYears.length ? null : `${through}-${renewalDate}`,
  }
}

export function offerText(offer: ReturnType<typeof resolveMembershipOffer>) {
  const { year, coversYears, nextRenewalDate } = offer
  if (nextRenewalDate) {
    const date = new Date(nextRenewalDate + 'T12:00:00Z').toLocaleDateString('da-DK', { dateStyle: 'long', timeZone: 'Europe/Copenhagen' })
    return `Du kan forny dit medlemskab fra ${date}.`
  }
  if (coversYears.length === 2) return `Én betaling dækker resten af ${year} og hele ${year + 1}. Det er vores måde at byde dig velkommen i klubben på.`
  return coversYears[0] === year ? `Betalingen dækker resten af ${year}.` : `Betalingen dækker hele ${year + 1}.`
}

export function renewalText(subscription: ReturnType<typeof resolveMembershipOffer>, amount: number) {
  const { coversYears, firstRenewalYear } = subscription
  const initial = coversYears.length ? `Du betaler ${amount} kr. nu.` : 'Du betaler ikke noget ved tilmelding.'
  return `${initial} I januar ${firstRenewalYear} trækker vi automatisk ${amount} kr. for medlemsåret ${firstRenewalYear}. Derefter trækker vi samme beløb hver januar.`
}

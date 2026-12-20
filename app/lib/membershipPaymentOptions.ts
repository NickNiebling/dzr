export type PaymentOption = {
  id: string
  label: string
  coversYears: number[]
}

const danishYear = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Europe/Copenhagen' })

export function membershipYear(now = new Date()): number {
  return Number(danishYear.format(now))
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

export function paymentOptionIssue(option: PaymentOption, coveredYears: ReadonlySet<number>, year = membershipYear()) {
  if (option.coversYears.some(y => coveredYears.has(y))) return 'covered'
  if (option.coversYears.includes(year + 1) && !coveredYears.has(year) && !option.coversYears.includes(year)) {
    return 'missing-current'
  }
  return null
}

export function normalizePaymentOptions(input: unknown): PaymentOption[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const options: PaymentOption[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as { id?: unknown; label?: unknown; coversYears?: unknown }
    const id = String(record.id || '').trim()
    const years = Array.isArray(record.coversYears)
      ? [...new Set(record.coversYears.map(Number).filter((year) => Number.isInteger(year) && year >= 2000 && year <= 2100))].sort((a, b) => a - b)
      : []
    if (!id || !years.length || seen.has(id)) continue
    seen.add(id)
    const label = String(record.label || id).trim() || id
    options.push({ id, label, coversYears: years })
  }
  return options
}

// Keep signup available for the current year if no periods are configured.
export function resolvePaymentOptions(input: unknown, now = new Date()): PaymentOption[] {
  const saved = normalizePaymentOptions(input)
  if (saved.length) return saved
  const year = membershipYear(now)
  return [{ id: 'current', label: String(year), coversYears: [year] }]
}

export function usesPaymentOptionFallback(input: unknown): boolean {
  return normalizePaymentOptions(input).length === 0
}

export function selectRenewalOption(
  options: PaymentOption[],
  coveredYears: Set<number>,
  preferredId: string,
  year = membershipYear(),
): string {
  let best: PaymentOption | undefined
  for (const option of options) {
    if (paymentOptionIssue(option, coveredYears, year)) continue
    if (option.id === preferredId) return option.id
    if (!best || option.coversYears.length > best.coversYears.length) best = option
  }
  return best?.id ?? ''
}

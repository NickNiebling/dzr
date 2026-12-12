export function parseZwiftId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const raw = String(value).trim()
  const id = Number(raw)
  return /^\d+$/.test(raw) && Number.isSafeInteger(id) && id > 0 ? String(id) : null
}

export const zwiftIssueLabels = {
  invalid: 'Invalid ID',
  missing: 'Missing ID',
  notFound: 'Not found on ZR',
}

export function zwiftIdIssue(value: unknown, missingRiders: ReadonlySet<string>): keyof typeof zwiftIssueLabels | '' {
  if (value == null || (typeof value === 'string' && !value.trim())) return 'missing'
  const id = parseZwiftId(value)
  if (!id) return 'invalid'
  return missingRiders.has(id) ? 'notFound' : ''
}

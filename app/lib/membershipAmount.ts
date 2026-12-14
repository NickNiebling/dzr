export function resolveDefaultAmountDkk(settings: {
  minAmountDkk?: number
  maxAmountDkk?: number
  defaultAmountDkk?: number
}) {
  const { defaultAmountDkk: amount, minAmountDkk: min, maxAmountDkk: max } = settings
  if (amount == null || !Number.isInteger(amount) || min == null || max == null) return null
  return min > 0 && amount >= min && amount <= max ? amount : null
}

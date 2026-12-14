export const FALLBACK_AMOUNT_DKK = 50

export function resolveDefaultAmountDkk(settings: {
  minAmountDkk?: number
  maxAmountDkk?: number
  defaultAmountDkk?: number
}) {
  const min = Number(settings.minAmountDkk ?? 10)
  const max = Number(settings.maxAmountDkk ?? 100)
  const amount = settings.defaultAmountDkk
  return Math.min(max, Math.max(min, typeof amount === 'number' && Number.isInteger(amount) ? amount : FALLBACK_AMOUNT_DKK))
}

export function validDefaultAmountDkk(amount: number, min: number, max: number) {
  return Number.isInteger(amount) && amount >= min && amount <= max
}

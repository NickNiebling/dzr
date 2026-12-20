import { randomBytes, randomInt } from 'node:crypto'

// No 0/O, 1/I/L or U, so a code read aloud or copied from paper is not mistyped.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
const GROUPS = 2
const GROUP_LENGTH = 4

/** A gift code such as `DZR-7KQ4-M2XH`. */
export function generateGiftCode(): string {
  const groups: string[] = []
  for (let g = 0; g < GROUPS; g++) {
    let group = ''
    for (let i = 0; i < GROUP_LENGTH; i++) group += ALPHABET[randomInt(ALPHABET.length)]
    groups.push(group)
  }
  return `DZR-${groups.join('-')}`
}

/** The private id of a gift: its document id and the path of its card page. */
export function generateCardToken(): string {
  return randomBytes(24).toString('base64url')
}

export function isCardToken(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Za-z0-9_-]{32}$/.test(input)
}

/**
 * The code as stored, from whatever the member typed: any case, spaces, dashes, with or without
 * the DZR prefix. Returns '' when it cannot be a gift code.
 */
export function normalizeGiftCode(input: unknown): string {
  let raw = String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (raw.startsWith('DZR') && raw.length === 3 + GROUPS * GROUP_LENGTH) raw = raw.slice(3)
  if (raw.length !== GROUPS * GROUP_LENGTH) return ''
  if ([...raw].some((c) => !ALPHABET.includes(c))) return ''
  const groups: string[] = []
  for (let g = 0; g < GROUPS; g++) groups.push(raw.slice(g * GROUP_LENGTH, (g + 1) * GROUP_LENGTH))
  return `DZR-${groups.join('-')}`
}

export type RedeemCheck =
  | { ok: true }
  | { ok: false; reason: 'expired' | 'already_covered' }

/**
 * Whether a gift for `giftYears` can be used by a member who is covered through
 * `coveredThroughYear` (null when never paid). A gift whose years are all over is expired; a
 * member who already has every year of the gift keeps the code free for somebody else.
 */
export function checkGiftRedeemable(giftYears: number[], coveredThroughYear: number | null, currentYear: number): RedeemCheck {
  const years = giftYears.filter((y) => Number.isInteger(y))
  if (!years.length || Math.max(...years) < currentYear) return { ok: false, reason: 'expired' }
  const covered = typeof coveredThroughYear === 'number' ? coveredThroughYear : -Infinity
  if (years.every((y) => y <= covered || y < currentYear)) return { ok: false, reason: 'already_covered' }
  return { ok: true }
}

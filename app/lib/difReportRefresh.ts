import type { buildDifReport } from './difReport'

export type DifReport = ReturnType<typeof buildDifReport> & {
  missingRiderIds: string[]
  year: number
  reportingYears: number[]
  lastSuccessfulRefresh: string | null
}

export const diagnosticLabels = {
  eligible: 'Eligible paid members',
  profilesFound: 'User profiles found',
  linkedMembers: 'Members with linked Zwift IDs',
  ridersRequested: 'ZwiftRacing riders requested',
  ridersReturned: 'Riders returned',
  recognizedAge: 'Recognized age bands',
  recognizedGender: 'Recognized genders',
  companionGender: 'Genders found through Companion',
  recordsWritten: 'Firestore records written',
  recordsUnchanged: 'Records unchanged',
  recordsSkipped: 'Records skipped',
  storedAge: 'Members with stored age',
  storedGender: 'Members with stored gender',
  storedAgeAndGender: 'Members with stored age and gender',
  classified: 'Unambiguously classified',
  estimated: 'Classified with an age estimate',
  unresolved: 'Unresolved from member data',
} as const

export type DifRefreshResult = {
  status: 'success' | 'partial' | 'failed'
  report?: DifReport
  diagnostics: Partial<Record<keyof typeof diagnosticLabels, number>>
  issue?: { step: string; reason: string }
}

export function parseZwiftId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const raw = String(value).trim()
  const id = Number(raw)
  return /^\d+$/.test(raw) && Number.isSafeInteger(id) && id > 0 ? String(id) : null
}

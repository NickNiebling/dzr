import type { buildDifReport } from './difReport'

export type DifReport = ReturnType<typeof buildDifReport> & {
  year: number
  reportingYears: number[]
  lastSuccessfulRefresh: string | null
}

export type DifRefreshResult = {
  status: 'success' | 'partial' | 'failed'
  report?: DifReport
  diagnostics: Partial<{
    eligible: number
    profilesFound: number
    linkedMembers: number
    ridersRequested: number
    ridersReturned: number
    recognizedAge: number
    recognizedGender: number
    companionGender: number
    recordsWritten: number
    recordsUnchanged: number
    recordsSkipped: number
    storedAge: number
    storedGender: number
    storedAgeAndGender: number
    classified: number
    estimated: number
    unresolved: number
  }>
  issue?: { step: string; reason: string }
}

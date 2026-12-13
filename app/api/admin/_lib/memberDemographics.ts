import type { CollectionReference } from 'firebase-admin/firestore'
import type { MemberDemographics } from '@/app/lib/difReport'
import { adminDb } from '@/app/utils/firebaseAdminConfig'

export const demographics = adminDb.collection('member_demographics')
export const READ_BATCH_SIZE = 200

export type StoredDemographics = MemberDemographics & {
  previousAccounts?: Record<string, MemberDemographics>
}

export async function readById<T>(collection: CollectionReference, ids: string[], fieldMask: string[]) {
  const records = new Map<string, T>()
  for (let offset = 0; offset < ids.length; offset += READ_BATCH_SIZE) {
    const refs = ids.slice(offset, offset + READ_BATCH_SIZE).map((id) => collection.doc(id))
    const docs = await adminDb.getAll(...refs, { fieldMask })
    for (const doc of docs) {
      if (doc.exists) records.set(doc.id, doc.data() as T)
    }
  }
  return records
}

export function matchingAccount(stored: StoredDemographics | undefined, zwiftId: string | null) {
  if (!stored || !zwiftId) return undefined
  return stored.zwiftId === zwiftId ? stored : stored.previousAccounts?.[zwiftId]
}

export function readDemographics(ids: string[]) {
  return readById<StoredDemographics>(demographics, ids, ['zwiftId', 'gender', 'birthYear', 'ageHistory', 'previousAccounts'])
}

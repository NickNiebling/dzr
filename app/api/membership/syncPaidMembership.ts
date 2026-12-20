import { syncClubMemberRole } from '@/app/utils/discordRoleSync'
import { refreshMembership } from './coverage'

/** Called only after the successful payment is stored. */
export async function syncPaidMembership(userId: string, fullName: string, source: string) {
  const { currentStatus } = await refreshMembership(userId, fullName)
  const { ensureDefaultCoachProfile } = await import('@/app/lib/ensureCoachProfile')
  await ensureDefaultCoachProfile(userId)
  return syncClubMemberRole({ userId, active: currentStatus === 'club', source })
}

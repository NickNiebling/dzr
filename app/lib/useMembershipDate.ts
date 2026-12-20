'use client'

import { useEffect, useState } from 'react'
import { membershipDate, nextUtcMidnight } from './membershipOffer'

// Anchor the browser clock to the settings response. Recheck after a sleeping tab resumes.
export function useMembershipDate(serverTime?: number) {
  const [today, setToday] = useState(() => membershipDate())
  useEffect(() => {
    const offset = serverTime == null ? 0 : serverTime - Date.now()
    let timer: ReturnType<typeof setTimeout>
    function refresh() {
      clearTimeout(timer)
      const now = new Date(Date.now() + offset)
      setToday(membershipDate(now))
      timer = setTimeout(refresh, nextUtcMidnight(now) - now.getTime() + 50)
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [serverTime])
  return today
}

export type MembershipSettings = {
  minAmountDkk: number
  maxAmountDkk: number
  defaultAmountDkk: number | null
  renewalDate: string
  serverTime: number
}

export async function fetchMembershipSettings(): Promise<MembershipSettings | null> {
  const response = await fetch('/api/membership/settings', { cache: 'no-store' }).catch(() => null)
  if (!response?.ok) return null
  const settings = await response.json().catch(() => null)
  return settings?.renewalDate && Number.isFinite(settings.serverTime) ? settings : null
}

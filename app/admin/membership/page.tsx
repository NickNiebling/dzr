'use client'

import { useCallback, useEffect, useState } from 'react'
import type { yearlyTotals } from '@/app/lib/difReport'
import AdminShell from '@/components/admin/AdminShell'
import DifMembershipReporting from './DifMembershipReporting'
import PaymentsTable from './PaymentsTable'
import type { DifReport } from '@/app/lib/difReportRefresh'
import { MissingRiderIds } from './ZwiftIssues'
import MembersTable from './MembersTable'
import ClubRoleCoverage from './ClubRoleCoverage'
import SubscriptionsTable from './SubscriptionsTable'
import GiftsTable from './GiftsTable'
import { useMembershipDate } from '@/app/lib/useMembershipDate'
import { isRenewalDate } from '@/app/lib/membershipOffer'
import RenewalDate from './RenewalDate'
import { Box, Button, Heading, Input, Table, TableContainer, Tbody, Td, Text, Th, Thead, Tr, useToast, HStack } from '@chakra-ui/react'

const amountFields = [
  ['minAmountDkk', 'Min DKK'],
  ['maxAmountDkk', 'Max DKK'],
  ['defaultAmountDkk', 'Default DKK (required)'],
] as const

export default function MembershipAdminPage() {
  const toast = useToast()
  const [report, setReport] = useState<DifReport>()
  const [settings, setSettings] = useState<{ minAmountDkk: string; maxAmountDkk: string; defaultAmountDkk: string; clubMemberRoleId: string; renewalDate: string } | null>(null)
  const [serverTime, setServerTime] = useState<number>()
  const today = useMembershipDate(serverTime)
  const year = Number(today.slice(0, 4))
  const [totals, setTotals] = useState<ReturnType<typeof yearlyTotals>>([])
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    const [settingsRes, totalsRes] = await Promise.all([
      fetch('/api/admin/membership/settings'),
      fetch('/api/admin/membership/totals'),
    ])
    const s = await settingsRes.json()
    const t = await totalsRes.json()
    if (!settingsRes.ok || !isRenewalDate(s?.renewalDate)) {
      throw new Error(s?.error || 'Could not load settings')
    }
    setServerTime(s.serverTime)
    setSettings({
      renewalDate: s.renewalDate,
      minAmountDkk: String(s.minAmountDkk ?? ''),
      defaultAmountDkk: String(s.defaultAmountDkk ?? ''),
      maxAmountDkk: String(s.maxAmountDkk ?? ''),
      clubMemberRoleId: s.clubMemberRoleId || '',
    })
    setTotals(t.totals || [])
    setLoadError('')
  }, [])

  useEffect(() => {
    load().catch((err: unknown) => {
      setLoadError(err instanceof Error ? err.message : 'Could not load settings')
    })
  }, [load])

  async function save() {
    if (!settings) {
      toast({ title: 'Settings not loaded', status: 'error' })
      return
    }
    setBusy(true)
    const res = await fetch('/api/admin/membership/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...settings,
        defaultAmountDkk: Number(settings.defaultAmountDkk),
      }),
    })
    setBusy(false)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      toast({ title: body.error || 'Save failed', status: 'error' })
      return
    }
    toast({ title: 'Settings saved', status: 'success' })
  }

  async function reconcile() {
    setBusy(true)
    const res = await fetch('/api/admin/membership/reconcile', { method: 'POST' })
    const body = await res.json().catch(() => ({}))
    setBusy(false)
    toast({
      title: res.ok ? `Reconciled ${body.total_users || 0} users` : (body.error || 'Failed'),
      status: res.ok ? 'success' : 'error',
    })
  }

  return (
    <AdminShell title="Membership">
      <Box borderWidth="1px" borderColor="gray.700" rounded="md" p={5} mb={6}>
        <Heading size="sm" mb={3}>Settings</Heading>
        {loadError ? <Text mb={3} color="red.300">{loadError}. Save is disabled until settings load.</Text> : null}
        <HStack mb={3} align="end" wrap="wrap">
          {amountFields.map(([key, label]) => (
            <Box key={key}>
              <Text as="label" htmlFor={key} fontSize="sm">{label}</Text>
              <Input
                id={key}
                type="number"
                isDisabled={!settings}
                value={settings?.[key] ?? ''}
                onChange={(e) => settings && setSettings({ ...settings, [key]: e.target.value })}
                bg="gray.900"
              />
            </Box>
          ))}
          <Box flex="1" minW="200px">
            <Text fontSize="sm">Club member Discord role ID</Text>
            <Input isDisabled={!settings} value={settings?.clubMemberRoleId ?? ''} onChange={(e) => settings && setSettings({ ...settings, clubMemberRoleId: e.target.value })} bg="gray.900" />
          </Box>
        </HStack>
        {settings && <RenewalDate value={settings.renewalDate} today={today}
          onChange={renewalDate => setSettings({ ...settings, renewalDate })} />}
        <HStack>
          <Button onClick={save} isLoading={busy} isDisabled={!settings || !settings.minAmountDkk || !settings.maxAmountDkk || !settings.defaultAmountDkk} colorScheme="red">Save settings</Button>
          <Button onClick={reconcile} isLoading={busy} variant="outline">Reconcile roles</Button>
          <Button as="a" href="/api/admin/membership/payments.csv" variant="outline">Download CSV</Button>
        </HStack>
      </Box>

      <ClubRoleCoverage />

      <SubscriptionsTable />
      <GiftsTable />

      <DifMembershipReporting currentYear={year} report={report} onReport={setReport} />

      <Heading size="sm" mb={3}>Totals per year</Heading>
      <TableContainer mb={8}>
        <Table size="sm">
          <Thead>
            <Tr>
              <Th color="gray.400">Year</Th>
              <Th color="gray.400" isNumeric>Amount DKK</Th>
              <Th color="gray.400" isNumeric>Payments</Th>
              <Th color="gray.400" isNumeric>Avg payment DKK</Th>
              <Th color="gray.400" isNumeric>Members</Th>
            </Tr>
          </Thead>
          <Tbody>
            {totals.map((t) => (
              <Tr key={t.year}>
                <Td>{t.year}</Td>
                <Td isNumeric>{t.totalAmountDkk}</Td>
                <Td isNumeric>{t.payments}</Td>
                <Td isNumeric>{t.avgPaymentDkk?.toFixed(2) ?? '—'}</Td>
                <Td isNumeric>{t.count}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </TableContainer>

      <HStack wrap="wrap" align="start" spacing={4}>
        <MissingRiderIds.Provider value={report?.missingRiderIds ?? []}>
          <PaymentsTable />
          <MembersTable currentYear={year} reportYear={report?.year ?? year} />
        </MissingRiderIds.Provider>
      </HStack>
    </AdminShell>
  )
}

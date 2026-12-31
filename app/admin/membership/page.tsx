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
import { Box, Button, Heading, Input, Table, TableContainer, Tbody, Td, Text, Th, Thead, Tooltip, Tr, useToast, HStack } from '@chakra-ui/react'

const amountFields = [
  ['minAmountDkk', 'Min DKK'],
  ['maxAmountDkk', 'Max DKK'],
  ['defaultAmountDkk', 'Default DKK (required)'],
] as const

const average = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })

const totalColumns = [
  ['Amount DKK', 'Payments received in the calendar year. Next year includes expected subscription payments.'],
  ['Payments', 'Number of payments in the calendar year. Next year includes expected subscription payments.'],
  ['Avg payment DKK', 'Average per payment. Memberships paid for in previous years do not affect the average.'],
  ['Members', 'Unique members covered for the year, including expected renewals for next year.'],
  ['Subscriptions', 'Unique members covered by subscription payments or an active agreement, including prepaid memberships.'],
  ['Sub. total DKK', 'Subscription payments in the calendar year, including expected payments for next year.'],
  ['Sub. avg DKK', 'Average per subscription payment. Prepaid memberships without a new charge do not affect the average.'],
]

export default function MembershipAdminPage() {
  const toast = useToast()
  const [report, setReport] = useState<DifReport>()
  const [settings, setSettings] = useState<{ minAmountDkk: string; maxAmountDkk: string; defaultAmountDkk: string; clubMemberRoleId: string; renewalDate: string } | null>(null)
  const [serverTime, setServerTime] = useState<number>()
  const today = useMembershipDate(serverTime)
  const year = Number(today.slice(0, 4))
  const [totals, setTotals] = useState<ReturnType<typeof yearlyTotals> | 'error'>([])
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    const settingsRes = await fetch('/api/admin/membership/settings')
    const s = await settingsRes.json()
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
    setLoadError('')
  }, [])

  useEffect(() => {
    load().catch((err: unknown) => {
      setLoadError(err instanceof Error ? err.message : 'Could not load settings')
    })
  }, [load])

  useEffect(() => {
    const controller = new AbortController()
    setTotals([])
    fetch('/api/admin/membership/totals', { signal: controller.signal })
      .then(res => res.ok ? res.json() : Promise.reject())
      .then(data => setTotals(data.totals))
      .catch(() => { if (!controller.signal.aborted) setTotals('error') })
    return () => controller.abort()
  }, [year])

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
              {totalColumns.map(([title, description]) => (
                <Th key={title} color="gray.400" isNumeric>
                  <Tooltip label={description}>
                    <Text as="span" tabIndex={0} cursor="help" borderBottom="1px dotted">{title}</Text>
                  </Tooltip>
                </Th>
              ))}
            </Tr>
          </Thead>
          <Tbody>
            {totals === 'error' ? (
              <Tr><Td colSpan={8} role="alert" color="red.300">Could not load totals</Td></Tr>
            ) : totals.map((t) => (
              <Tr key={t.year}>
                <Td>{t.year}</Td>
                <Td isNumeric>{t.totalAmountDkk}</Td>
                <Td isNumeric>{t.payments}</Td>
                <Td isNumeric>{t.avgPaymentDkk == null ? '—' : average.format(t.avgPaymentDkk)}</Td>
                <Td isNumeric>{t.count}</Td>
                <Td isNumeric>{t.subscriptions}</Td>
                <Td isNumeric>{t.subscriptionTotalDkk}</Td>
                <Td isNumeric>{t.avgSubscriptionDkk == null ? '—' : average.format(t.avgSubscriptionDkk)}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </TableContainer>

      <HStack wrap="wrap" align="start" spacing={4}>
        <MissingRiderIds.Provider value={report?.missingRiderIds ?? []}>
          <PaymentsTable />
          <MembersTable key={year} currentYear={year} reportYear={report?.year ?? year} />
        </MissingRiderIds.Provider>
      </HStack>
    </AdminShell>
  )
}

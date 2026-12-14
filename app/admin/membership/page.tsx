'use client'

import { validDefaultAmountDkk } from '@/app/lib/membershipAmount'
import { useCallback, useEffect, useState } from 'react'
import type { yearlyTotals } from '@/app/lib/difReport'
import AdminShell from '@/components/admin/AdminShell'
import DifMembershipReporting from './DifMembershipReporting'
import PaymentsTable from './PaymentsTable'
import type { DifReport } from '@/app/lib/difReportRefresh'
import { MissingRiderIds } from './ZwiftIssues'
import MembersTable from './MembersTable'
import ClubRoleCoverage from './ClubRoleCoverage'
import { Box, Button, Checkbox, Heading, Input, Table, TableContainer, Tbody, Td, Text, Th, Thead, Tr, useToast, HStack, Stack } from '@chakra-ui/react'

type PaymentOption = { id: string; label?: string; coversYears?: number[] }
type PeriodFlags = { current: boolean; next: boolean; both: boolean }

function sameYears(option: PaymentOption, years: number[]) {
  const got = [...(option.coversYears || [])].map(Number).filter(Number.isFinite).sort((a, b) => a - b)
  return got.length === years.length && got.every((year, index) => year === years[index])
}

function periodFlags(options: PaymentOption[], year: number): PeriodFlags {
  return {
    current: options.some((option) => sameYears(option, [year])),
    next: options.some((option) => sameYears(option, [year + 1])),
    both: options.some((option) => sameYears(option, [year, year + 1])),
  }
}

function customPeriods(options: PaymentOption[], year: number): PaymentOption[] {
  return options.filter((option) =>
    !sameYears(option, [year]) &&
    !sameYears(option, [year + 1]) &&
    !sameYears(option, [year, year + 1])
  )
}

function periodsToOptions(flags: PeriodFlags, year: number, custom: PaymentOption[]): PaymentOption[] {
  const options: PaymentOption[] = []
  if (flags.current) options.push({ id: 'current', label: String(year), coversYears: [year] })
  if (flags.next) options.push({ id: 'next', label: String(year + 1), coversYears: [year + 1] })
  if (flags.both) options.push({ id: 'current-next', label: `${year}/${year + 1}`, coversYears: [year, year + 1] })
  return [...options, ...custom]
}

export default function MembershipAdminPage() {
  const toast = useToast()
  const [year] = useState(() => new Date().getUTCFullYear())
  const [report, setReport] = useState<DifReport>()
  const [settings, setSettings] = useState<{ minAmountDkk: string; maxAmountDkk: string; defaultAmountDkk: string; clubMemberRoleId: string } | null>(null)
  const [periods, setPeriods] = useState<PeriodFlags>({ current: false, next: false, both: false })
  const [customOptions, setCustomOptions] = useState<PaymentOption[]>([])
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
    if (!settingsRes.ok || !Array.isArray(s?.paymentOptions)) {
      throw new Error(s?.error || 'Could not load settings')
    }
    const paymentOptions: PaymentOption[] = s.paymentOptions
    setSettings({
      minAmountDkk: String(s.minAmountDkk ?? ''),
      defaultAmountDkk: String(s.defaultAmountDkk ?? ''),
      maxAmountDkk: String(s.maxAmountDkk ?? ''),
      clubMemberRoleId: s.clubMemberRoleId || '',
    })
    setPeriods(periodFlags(paymentOptions, year))
    setCustomOptions(customPeriods(paymentOptions, year))
    setTotals(t.totals || [])
    setLoadError('')
  }, [year])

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
    const defaultAmountDkk = Number(settings.defaultAmountDkk)
    if (!validDefaultAmountDkk(defaultAmountDkk, Number(settings.minAmountDkk), Number(settings.maxAmountDkk))) {
      toast({ title: 'Enter a whole DKK amount between Min and Max for the default', status: 'error' })
      return
    }
    setBusy(true)
    const res = await fetch('/api/admin/membership/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...settings,
        defaultAmountDkk,
        paymentOptions: periodsToOptions(periods, year, customOptions),
      }),
    })
    setBusy(false)
    toast({ title: res.ok ? 'Settings saved' : 'Save failed', status: res.ok ? 'success' : 'error' })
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
        {loadError ? <Text mb={3} color="red.300">{loadError}. Save is disabled so payment periods are not wiped.</Text> : null}
        <HStack mb={3} align="end" wrap="wrap">
          <Box>
            <Text fontSize="sm">Min DKK</Text>
            <Input type="number" isDisabled={!settings} value={settings?.minAmountDkk ?? ''} onChange={(e) => settings && setSettings({ ...settings, minAmountDkk: e.target.value })} bg="gray.900" />
          </Box>
          <Box>
            <Text fontSize="sm">Max DKK</Text>
            <Input type="number" isDisabled={!settings} value={settings?.maxAmountDkk ?? ''} onChange={(e) => settings && setSettings({ ...settings, maxAmountDkk: e.target.value })} bg="gray.900" />
          </Box>
          <Box>
            <Text as="label" htmlFor="defaultAmountDkk" fontSize="sm">Default DKK</Text>
            <Input
              id="defaultAmountDkk"
              type="number"
              min={settings?.minAmountDkk}
              max={settings?.maxAmountDkk}
              isDisabled={!settings}
              value={settings?.defaultAmountDkk ?? ''}
              onChange={(e) => settings && setSettings({ ...settings, defaultAmountDkk: e.target.value })}
              bg="gray.900"
            />
          </Box>
          <Box flex="1" minW="200px">
            <Text fontSize="sm">Club member Discord role ID</Text>
            <Input isDisabled={!settings} value={settings?.clubMemberRoleId ?? ''} onChange={(e) => settings && setSettings({ ...settings, clubMemberRoleId: e.target.value })} bg="gray.900" />
          </Box>
        </HStack>
        <Stack spacing={2} mb={4}>
          <Text fontSize="sm">Payment periods</Text>
          <Checkbox isChecked={periods.current} onChange={(e) => setPeriods({ ...periods, current: e.target.checked })}>
            Current year ({year})
          </Checkbox>
          <Checkbox isChecked={periods.next} onChange={(e) => setPeriods({ ...periods, next: e.target.checked })}>
            Next year ({year + 1})
          </Checkbox>
          <Checkbox isChecked={periods.both} onChange={(e) => setPeriods({ ...periods, both: e.target.checked })}>
            Current + next year ({year}/{year + 1})
          </Checkbox>
          {!periods.current && !periods.next && !periods.both && customOptions.length === 0 ? (
            <Text fontSize="sm" color="orange.300">
              No period is saved. New members can still pay for {year}, so signup does not stop.
            </Text>
          ) : null}
        </Stack>
        <HStack>
          <Button onClick={save} isLoading={busy} isDisabled={!settings || !settings.minAmountDkk || !settings.maxAmountDkk} colorScheme="red">Save settings</Button>
          <Button onClick={reconcile} isLoading={busy} variant="outline">Reconcile roles</Button>
          <Button as="a" href="/api/admin/membership/payments.csv" variant="outline">Download CSV</Button>
        </HStack>
      </Box>

      <ClubRoleCoverage />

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

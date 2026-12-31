import { useEffect, useMemo, useState } from 'react'
import { Box, Button, Heading, HStack, Select, Text, Tooltip } from '@chakra-ui/react'
import type { ColumnDef } from '@tanstack/react-table'
import type { MemberRow } from '@/app/api/admin/members/route'
import DataTable from '@/components/admin/DataTable'
import ZwiftIdCell from '@/components/admin/ZwiftIdCell'
import { issueColumn, useZwiftIssues } from './ZwiftIssues'

type Coverage = MemberRow['coverage'][number]

const indicators = {
  paid: { icon: '✔️', label: 'One-time payment' },
  subscription_paid: { icon: '✅', label: 'Subscription paid' },
  subscription_expected: { icon: '(✅)', label: 'Subscription expected' },
}

const yearFilters: Record<string, (Coverage | 'none')[]> = {
  'Paid or expected': ['paid', 'subscription_paid', 'subscription_expected'],
  Paid: ['paid', 'subscription_paid'],
  'One-time payment': ['paid'],
  'Subscription payment or expected': ['subscription_paid', 'subscription_expected'],
  'Subscription paid': ['subscription_paid'],
  'Subscription expected': ['subscription_expected'],
  'No coverage': ['none'],
}

function ActiveSubscription({ subscription }: { subscription: MemberRow['activeSubscription'] }) {
  if (!subscription) return null
  const { amountDkk, nextChargeDate } = subscription
  return (
    <Tooltip label={<>
      Active subscription<br />
      {amountDkk != null && <>Amount: {amountDkk} DKK</>}
      {nextChargeDate && <><br />Next expected payment: {nextChargeDate.split('-').reverse().join('/')}</>}
    </>}>
      <span role="img" aria-label="Active subscription" tabIndex={0}>✅</span>
    </Tooltip>
  )
}

export default function MembersTable({ currentYear, reportYear }: { currentYear: number; reportYear: number }) {
  const [members, setMembers] = useState<MemberRow[] | 'idle' | 'loading' | 'error'>('idle')
  const [filter, setFilter] = useState('all')

  const requested = members !== 'idle' && members !== 'error'
  useEffect(() => {
    if (!requested) return
    const controller = new AbortController()
    setMembers('loading')
    fetch('/api/admin/members?type=paying', { signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(body => setMembers(Array.isArray(body.members) ? body.members : 'error'))
      .catch(() => { if (!controller.signal.aborted) setMembers('error') })
    return () => controller.abort()
  }, [requested, currentYear])

  const filtered = useMemo(() => {
    if (!Array.isArray(members)) return
    if (filter === 'all') return members
    if (filter === 'dif') return members.filter(member => member.difYears.includes(reportYear))
    if (filter === 'active') return members.filter(member => member.years.includes(currentYear))
    return members.filter(member => member.coverage[Number(filter)])
  }, [members, filter, currentYear, reportYear])

  const { rows, selector } = useZwiftIssues(filtered)

  if (!Array.isArray(members) || !rows) return <>
    <Button onClick={() => setMembers('loading')} isLoading={members === 'loading'} loadingText="Loading members">Load members</Button>
    {members === 'error' && <Text role="alert" color="red.300">Could not load members</Text>}
  </>

  const years = [...new Set(members.flatMap(member => Object.keys(member.coverage).map(Number)))].sort((a, b) => a - b)
  const columns: ColumnDef<MemberRow>[] = [
    { header: 'Name', accessorFn: member => member.name || member.id },
    {
      id: 'activeSubscription',
      header: 'Active sub.',
      enableGlobalFilter: false,
      accessorFn: member => member.activeSubscription ? 'Yes' : 'No',
      filterFn: 'equals',
      cell: ({ row }) => <ActiveSubscription subscription={row.original.activeSubscription} />,
    },
    { header: 'Zwift ID', accessorKey: 'zwiftId', cell: ZwiftIdCell, sortingFn: 'alphanumeric' },
    issueColumn,
    {
      header: 'Birth year',
      accessorKey: 'birthYear',
      sortingFn: 'basic',
      cell: ({ row }) => {
        const { birthYear, estimated } = row.original
        return birthYear === null ? '—' : `${birthYear}${estimated ? ' (est)' : ''}`
      },
    },
    {
      header: 'Gender',
      accessorKey: 'gender',
      filterFn: (row, _, value) => Boolean(row.original.gender?.startsWith(value.trim().toLowerCase())),
      cell: ({ getValue }) => getValue<string>() ?? '—',
    },
    { header: 'Age group', accessorKey: 'ageGroup', sortingFn: 'alphanumeric', cell: ({ getValue }) => getValue<string>() ?? '—' },
    ...years.map((year): ColumnDef<MemberRow> => ({
      header: String(year),
      enableGlobalFilter: false,
      accessorFn: member => member.coverage[year] ?? 'none',
      filterFn: (row, id, value) => yearFilters[value].includes(row.getValue(id)),
      cell: ({ getValue }) => {
        const status = getValue<Coverage | 'none'>()
        if (status === 'none') return null
        const { icon, label } = indicators[status]
        return <span role="img" aria-label={label}>{icon}</span>
      },
    })),
  ]
  return (
    <Box w="full">
      <Heading size="sm" mb={3}>Members</Heading>
      <Select aria-label="Membership filter" maxW="16rem" mb={3} value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">All members</option>
        <option value="active">Active now ({currentYear})</option>
        <option value="dif">DIF eligible ({reportYear})</option>
        {years.map(year => <option key={year}>{year}</option>)}
      </Select>
      {selector}
      <HStack mb={3} spacing={4} wrap="wrap" fontSize="sm">
        {Object.values(indicators).map(({ icon, label }) => (
          <Text key={label}><span aria-hidden="true">{icon}</span> {label}</Text>
        ))}
      </HStack>
      <DataTable label="Members" columns={columns} data={rows} total={members.length} getRowId={member => member.id}
        filterLabels={{
          activeSubscription: { label: 'Active sub.', options: ['Yes', 'No'] },
          birthYear: 'Birth year', gender: 'Gender', ageGroup: 'Age group',
          ...Object.fromEntries(years.map(year => [year, { label: String(year), options: Object.keys(yearFilters) }])),
        }} />
    </Box>
  )
}

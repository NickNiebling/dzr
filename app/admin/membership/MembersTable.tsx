import { useMemo, useState } from 'react'
import { Box, Button, Heading, Select, Text } from '@chakra-ui/react'
import type { ColumnDef } from '@tanstack/react-table'
import type { payingMembers } from '@/app/lib/difReport'
import DataTable from '@/components/admin/DataTable'
import ZwiftIdCell from '@/components/admin/ZwiftIdCell'
import { issueColumn, useZwiftIssues } from './ZwiftIssues'

type Member = ReturnType<typeof payingMembers>[number]

export default function MembersTable({ currentYear, reportYear }: { currentYear: number; reportYear: number }) {
  const [members, setMembers] = useState<Member[] | 'idle' | 'loading' | 'error'>('idle')
  const [filter, setFilter] = useState('all')

  async function load() {
    setMembers('loading')
    try {
      const response = await fetch('/api/admin/members?type=paying')
      const body = await response.json()
      if (!response.ok || !Array.isArray(body.members)) throw new Error()
      setMembers(body.members)
    } catch {
      setMembers('error')
    }
  }

  const filtered = useMemo(() => Array.isArray(members) ? members.filter(member =>
    filter === 'all' || (filter === 'dif' ? member.difYears.includes(reportYear)
      : member.years.includes(filter === 'active' ? currentYear : Number(filter)))
  ) : undefined, [members, filter, currentYear, reportYear])

  const { rows, selector } = useZwiftIssues(filtered)

  if (!Array.isArray(members) || !rows) return <>
    <Button onClick={load} isLoading={members === 'loading'} loadingText="Loading members">Load members</Button>
    {members === 'error' && <Text role="alert" color="red.300">Could not load members</Text>}
  </>

  const years = [...new Set(members.flatMap(member => member.years))].sort((a, b) => a - b)
  const columns: ColumnDef<Member>[] = [
    { header: 'Name', accessorFn: member => member.name || member.id },
    { header: 'Zwift ID', accessorKey: 'zwiftId', cell: ZwiftIdCell, sortingFn: 'alphanumeric' },
    issueColumn,
    ...years.map((year): ColumnDef<Member> => ({
      header: String(year),
      enableGlobalFilter: false,
      accessorFn: member => member.years.includes(year) ? 'Yes' : 'No',
      cell: ({ getValue }) => getValue() === 'Yes' ? '✓' : '',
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
      <DataTable label="Members" columns={columns} data={rows} total={members.length} getRowId={member => member.id}
        filterLabels={Object.fromEntries(years.map(year => [year, `${year} (yes/no)`]))} />
    </Box>
  )
}

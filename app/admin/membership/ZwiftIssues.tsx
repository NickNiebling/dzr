import { createContext, useContext, useMemo, useState } from 'react'
import { zwiftIdIssue, zwiftIssueLabels } from '@/app/lib/zwiftId'
import { Badge, Select } from '@chakra-ui/react'

export const MissingRiderIds = createContext<string[]>([])

export function useZwiftIssues<T extends { zwiftId?: string | number }>(data?: T[]) {
  const missing = useContext(MissingRiderIds)
  const [filter, setFilter] = useState('')
  const rows = useMemo(() => {
    const ids = new Set(missing)
    return data?.map(row => ({ ...row, zwiftIssue: zwiftIdIssue(row.zwiftId, ids) }))
  }, [data, missing])

  const filtered = useMemo(() => {
    if (!filter) return rows
    return rows?.filter(row => filter === 'any' ? !!row.zwiftIssue : row.zwiftIssue === filter)
  }, [rows, filter])

  const selector = (
    <Select aria-label="Zwift ID filter" maxW="16rem" mb={3} value={filter} onChange={event => setFilter(event.target.value)}>
      <option value="">All Zwift IDs</option>
      <option value="any">All flagged IDs</option>
      {Object.entries(zwiftIssueLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </Select>
  )
  return { rows: filtered, selector }
}

export const issueColumn = {
  header: 'Zwift ID issue',
  accessorKey: 'zwiftIssue',
  sortDescFirst: true,
  cell: ({ getValue }: { getValue: () => unknown }) => {
    const issue = getValue() as ReturnType<typeof zwiftIdIssue>
    return issue && <Badge colorScheme="red">{zwiftIssueLabels[issue]}</Badge>
  },
}

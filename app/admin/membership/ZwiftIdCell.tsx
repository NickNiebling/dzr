import { createContext, useContext, useMemo, useState } from 'react'
import { parseZwiftId } from '@/app/lib/difReportRefresh'
import { Badge, Link, Select } from '@chakra-ui/react'

export const MissingRiderIds = createContext<string[]>([])

export function useZwiftIssues<T extends { zwiftId?: string | number }>(data?: T[]) {
  const missing = useContext(MissingRiderIds)
  const [filter, setFilter] = useState('')
  const rows = useMemo(() => {
    const ids = new Set(missing)
    return data?.map(row => {
      const raw = String(row.zwiftId ?? '').trim()
      const id = parseZwiftId(raw)
      const zwiftIssue = !raw ? 'Missing ID' : !id ? 'Invalid ID' : ids.has(id) ? 'Not found on ZR' : ''
      return { ...row, zwiftIssue }
    }).filter(row => !filter || (filter === 'any' ? !!row.zwiftIssue : row.zwiftIssue === filter))
  }, [data, missing, filter])

  const selector = (
    <Select aria-label="Zwift ID filter" maxW="16rem" mb={3} value={filter} onChange={event => setFilter(event.target.value)}>
      <option value="">All Zwift IDs</option>
      <option value="any">All flagged IDs</option>
      <option>Invalid ID</option>
      <option>Missing ID</option>
      <option>Not found on ZR</option>
    </Select>
  )
  return { rows, selector }
}

export const issueColumn = {
  header: 'Zwift ID issue',
  accessorKey: 'zwiftIssue',
  sortDescFirst: true,
  cell: ({ getValue }: { getValue: () => unknown }) => {
    const issue = String(getValue())
    return issue && <Badge colorScheme="red">{issue}</Badge>
  },
}

export default function ZwiftIdCell({ getValue }: { getValue: () => unknown }) {
  const raw = String(getValue() ?? '').trim()
  const id = parseZwiftId(raw)
  if (!id) return raw

  return <>
    {id}{' '}
    <Link isExternal color="blue.300" href={`https://zwiftpower.com/profile.php?z=${id}`} title="ZwiftPower">ZP</Link>{' '}
    <Link isExternal color="blue.300" href={`https://www.zwiftracing.app/riders/${id}`} title="ZwiftRacing.app">ZR</Link>
  </>
}

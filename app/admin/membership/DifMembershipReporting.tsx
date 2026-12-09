'use client'

import { useEffect, useState } from 'react'
import { Box, Button, Flex, Heading, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from '@chakra-ui/react'
import type { buildDifReport } from '@/app/lib/difReport'

type Report = ReturnType<typeof buildDifReport> & {
  year: number
  reportingYears: number[]
  lastSuccessfulRefresh: string | null
}

const columns = { male: 'Male', female: 'Female', other: 'Other gender identity', total: 'Total' } as const

export default function DifMembershipReporting({ currentYear }: { currentYear: number }) {
  const [report, setReport] = useState<Report>()
  const [busy, setBusy] = useState<'GET' | 'POST' | null>('GET')
  const [error, setError] = useState('')

  async function load(year: number, method: 'GET' | 'POST', signal?: AbortSignal) {
    setBusy(method)
    setError('')
    try {
      const response = await fetch(`/api/admin/membership/dif-report?year=${year}`, { method, signal })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not load DIF report')
      if (!signal?.aborted) setReport(data)
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : 'Could not load DIF report')
    } finally {
      if (!signal?.aborted) setBusy(null)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void load(currentYear, 'GET', controller.signal)
    return () => controller.abort()
  }, [currentYear])

  const year = report?.year ?? currentYear
  return (
    <Box as="section" borderWidth="1px" borderColor="gray.700" rounded="md" p={5} mb={6}>
      <Heading size="sm" mb={3}>DIF Membership Reporting</Heading>
      <Flex gap={3} align="center" wrap="wrap" mb={3}>
        <label htmlFor="dif-year">Reporting year</label>
        <Select id="dif-year" w="7rem" value={year} isDisabled={!!busy}
          onChange={event => void load(Number(event.target.value), 'GET')}>
          {(report?.reportingYears ?? [year]).map(option => <option key={option}>{option}</option>)}
        </Select>
        <Button isDisabled={!!busy} isLoading={busy === 'POST'} loadingText="Refreshing"
          onClick={() => void load(year, 'POST')} variant="outline">Refresh demographic data</Button>
      </Flex>
      {busy === 'GET' && <Text role="status">Loading report…</Text>}
      {error && <Text role="alert" color="red.300">{error}</Text>}
      {report && <>
        <Text fontSize="sm">Last successful refresh {report.lastSuccessfulRefresh
          ? new Date(report.lastSuccessfulRefresh).toLocaleString() : 'Never'}</Text>
        <Box overflowX="auto" my={3}>
          <Table size="sm" aria-label={`DIF membership report for ${year}`}>
            <Thead><Tr>
              <Th scope="col">Age group</Th>
              {Object.values(columns).map(label => <Th scope="col" isNumeric key={label}>{label}</Th>)}
            </Tr></Thead>
            <Tbody>
              {[...report.rows, { ageGroup: 'Total', ...report.total }].map(row => (
                <Tr key={row.ageGroup}>
                  <Th scope="row">{row.ageGroup}</Th>
                  {(Object.keys(columns) as (keyof typeof columns)[]).map(key => <Td key={key} isNumeric>{row[key]}</Td>)}
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
        <Text fontSize="sm">
          Total eligible members {report.quality.eligible} · Unambiguously classified {report.quality.classified}
          {' · '}Estimated {report.quality.estimated} · Unresolved {report.quality.unresolved}
        </Text>
        {report.quality.unresolved > 0 && <Text fontSize="sm">Unresolved members are included in the eligible count.</Text>}
      </>}
    </Box>
  )
}

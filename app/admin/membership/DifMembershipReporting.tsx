'use client'

import { useEffect, useState } from 'react'
import {
  Box, Button, FormControl, FormLabel, Heading, Select, SimpleGrid, Stack,
  Table, Tbody, Td, Text, Tfoot, Th, Thead, Tr,
} from '@chakra-ui/react'
import type { DifReport } from '@/app/lib/difReport'

type MembershipReport = DifReport & {
  year: number
  reportingYears: number[]
  lastSuccessfulRefresh: string | null
}

const QUALITY_LABELS = {
  eligible: 'Total eligible members',
  classified: 'Unambiguously classified members',
  estimated: 'Estimated members',
  unresolved: 'Unresolved members',
} as const

async function fetchReport(year: number, method: 'GET' | 'POST', signal?: AbortSignal): Promise<MembershipReport> {
  const res = await fetch(`/api/admin/membership/dif-report?year=${year}`, { method, signal })
  const body = await res.json().catch(() => null)
  if (!res.ok || !body) {
    throw new Error(body?.error || (method === 'POST' ? 'Could not refresh demographic data' : 'Could not load DIF report'))
  }
  return body
}

function CountCells({ counts }: { counts: DifReport['total'] }) {
  return (
    <>
      <Td isNumeric>{counts.male}</Td>
      <Td isNumeric>{counts.female}</Td>
      <Td isNumeric>{counts.other}</Td>
      <Td isNumeric>{counts.total}</Td>
    </>
  )
}

export default function DifMembershipReporting({ currentYear }: { currentYear: number }) {
  const [year, setYear] = useState(currentYear)
  const [report, setReport] = useState<MembershipReport | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const selectedReport = report?.year === year ? report : null
  const refreshTime = selectedReport?.lastSuccessfulRefresh

  useEffect(() => {
    const controller = new AbortController()
    fetchReport(year, 'GET', controller.signal).then((data) => {
      if (!controller.signal.aborted) setReport(data)
    }).catch((err: Error) => {
      if (!controller.signal.aborted) setError(err.message)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [year])

  async function refresh() {
    setRefreshing(true)
    setError('')
    try {
      setReport(await fetchReport(year, 'POST'))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh demographic data')
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <Box as="section" aria-labelledby="dif-membership-heading" borderWidth="1px" borderColor="gray.700" rounded="md" p={5} mb={6}>
      <Heading id="dif-membership-heading" size="sm" mb={3}>DIF Membership Reporting</Heading>
      <Stack direction={{ base: 'column', sm: 'row' }} align={{ base: 'stretch', sm: 'flex-end' }} spacing={3} mb={3}>
        <FormControl maxW={{ sm: '10rem' }}>
          <FormLabel fontSize="sm">Reporting year</FormLabel>
          <Select
            bg="gray.900"
            value={year}
            isDisabled={refreshing}
            onChange={(event) => {
              setError('')
              setLoading(true)
              setYear(Number(event.target.value))
            }}
          >
            {(report?.reportingYears ?? [currentYear]).map((option) => <option key={option} value={option}>{option}</option>)}
          </Select>
        </FormControl>
        <Button onClick={refresh} isLoading={refreshing} isDisabled={loading || refreshing} loadingText="Refreshing" variant="outline">
          Refresh demographic data
        </Button>
      </Stack>
      {selectedReport && (
        <Text fontSize="sm" color="gray.400" mb={4}>
          Last successful refresh{' '}
          {refreshTime ? <time dateTime={refreshTime}>{new Date(refreshTime).toLocaleString()}</time> : 'Never'}
        </Text>
      )}
      {error && <Text role="alert" color="red.300" mb={4}>{error}</Text>}
      {loading && !refreshing && <Text role="status" color="gray.400">Loading report…</Text>}
      {selectedReport && (
        <>
          <Box overflowX="auto" mb={4}>
            <Table size="sm" aria-label={`DIF membership report for ${year}`}>
              <Thead>
                <Tr>
                  <Th scope="col" color="gray.400">Age group</Th>
                  <Th scope="col" color="gray.400" isNumeric>Male</Th>
                  <Th scope="col" color="gray.400" isNumeric>Female</Th>
                  <Th scope="col" color="gray.400" isNumeric>Other gender identity</Th>
                  <Th scope="col" color="gray.400" isNumeric>Total</Th>
                </Tr>
              </Thead>
              <Tbody>
                {selectedReport.rows.map((row) => (
                  <Tr key={row.ageGroup}>
                    <Th scope="row" color="inherit">{row.ageGroup}</Th>
                    <CountCells counts={row} />
                  </Tr>
                ))}
              </Tbody>
              <Tfoot>
                <Tr fontWeight="semibold">
                  <Th scope="row" color="inherit">Total</Th>
                  <CountCells counts={selectedReport.total} />
                </Tr>
              </Tfoot>
            </Table>
          </Box>
          <SimpleGrid as="dl" columns={{ base: 2, lg: 4 }} spacing={3} fontSize="sm">
            {(Object.keys(QUALITY_LABELS) as (keyof typeof QUALITY_LABELS)[]).map((key) => (
              <Box key={key}>
                <Text as="dt" color="gray.400">{QUALITY_LABELS[key]}</Text>
                <Text as="dd" fontWeight="semibold">{selectedReport.quality[key]}</Text>
              </Box>
            ))}
          </SimpleGrid>
          {selectedReport.quality.unresolved > 0 && (
            <Text fontSize="sm" color="gray.400" mt={3}>
              The table counts members whose gender and age group can be determined from the available data.
              The eligible total also includes unresolved members.
            </Text>
          )}
        </>
      )}
    </Box>
  )
}

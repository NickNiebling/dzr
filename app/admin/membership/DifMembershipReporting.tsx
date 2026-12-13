'use client'

import { useCallback, useEffect, useState } from 'react'
import { Box, Button, Flex, Heading, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from '@chakra-ui/react'
import { diagnosticLabels, type DifRefreshResult, type DifReport } from '@/app/lib/difReportRefresh'

const columns = { male: 'Male', female: 'Female', other: 'Other gender identity', total: 'Total' } as const
const refreshStatuses = {
  success: { label: 'Refresh successful', color: 'green.200' },
  partial: { label: 'Refresh partially successful', color: 'yellow.200' },
  failed: { label: 'Refresh failed', color: 'red.200' },
} as const

export default function DifMembershipReporting({ currentYear, report, onReport }: { currentYear: number; report?: DifReport; onReport: (report: DifReport) => void }) {
  const [refreshResult, setRefreshResult] = useState<DifRefreshResult>()
  const [busy, setBusy] = useState<'GET' | 'POST' | null>('GET')
  const [error, setError] = useState('')

  const load = useCallback(async (year: number, method: 'GET' | 'POST', signal?: AbortSignal) => {
    setBusy(method)
    setError('')
    setRefreshResult(undefined)
    try {
      const response = await fetch(`/api/admin/membership/dif-report?year=${year}`, { method, signal })
      const data = await response.json().catch(() => null)
      if (signal?.aborted) return
      if (method === 'POST' && data?.diagnostics && Object.hasOwn(refreshStatuses, data.status)) {
        setRefreshResult(data)
        if (data.report) onReport(data.report)
        return
      }
      if (!data || !response.ok || method === 'POST') {
        throw new Error(data?.error || `Unexpected server response (HTTP ${response.status})`)
      }
      onReport(data)
    } catch (err) {
      if (signal?.aborted) return
      const reason = err instanceof Error ? err.message : 'Could not load DIF report'
      if (method === 'POST') {
        setRefreshResult({ status: 'failed', diagnostics: {}, issue: { step: 'Refresh request', reason } })
      } else {
        setError(reason)
      }
    } finally {
      if (!signal?.aborted) setBusy(null)
    }
  }, [onReport])

  useEffect(() => {
    const controller = new AbortController()
    void load(currentYear, 'GET', controller.signal)
    return () => controller.abort()
  }, [currentYear, load])

  const year = report?.year ?? currentYear
  const unallocated = report?.proportional?.unallocated ?? 0
  const refreshStatus = refreshResult && refreshStatuses[refreshResult.status]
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
      {refreshResult && refreshStatus && (
        <Box borderWidth="1px" borderColor="gray.700" bg="gray.900" rounded="md" fontSize="sm" p={3} mb={3}>
          <Box role={refreshResult.status === 'failed' ? 'alert' : 'status'}>
            <Text fontWeight="semibold" color={refreshStatus.color}>{refreshStatus.label}</Text>
            {refreshResult.issue && (
              <Text><strong>{refreshResult.issue.step}</strong> · {refreshResult.issue.reason}</Text>
            )}
          </Box>
          <Flex wrap="wrap" columnGap={4} rowGap={1} mt={1}>
            {(Object.keys(diagnosticLabels) as (keyof typeof diagnosticLabels)[]).map(key => {
              const count = refreshResult.diagnostics[key]
              return count === undefined ? null : (
                <Text key={key}>{diagnosticLabels[key]} <strong>{count}</strong></Text>
              )
            })}
          </Flex>
        </Box>
      )}
      {report && <>
        <Text fontSize="sm">Last successful refresh {report.lastSuccessfulRefresh
          ? new Date(report.lastSuccessfulRefresh).toLocaleString() : 'Never'}</Text>
        <Box overflowX="auto" my={3}>
          <Table size="sm" aria-label={`DIF membership report for ${year}`} sx={{ th: { color: 'gray.200' } }}>
            <Thead><Tr>
              <Th scope="col">Age group</Th>
              {Object.values(columns).map(label => <Th scope="col" isNumeric key={label}>{label}</Th>)}
            </Tr></Thead>
            <Tbody>
              {[...report.rows, { ageGroup: 'Total', ...report.total }].map((row, index) => (
                <Tr key={row.ageGroup}>
                  <Th scope="row">{row.ageGroup}</Th>
                  {(Object.keys(columns) as (keyof typeof columns)[]).map(key => {
                    const counts = index === report.rows.length ? report.proportional?.total : report.proportional?.rows[index]
                    const added = counts?.[key] ?? 0
                    return <Td key={key} isNumeric>{added ? <>
                      {row[key] - added}+<Text as="span" color="yellow.200">{added}</Text>={row[key]}
                    </> : row[key]}</Td>
                  })}
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
        <Text fontSize="sm">
          Total eligible members {report.quality.eligible} · Unambiguously classified {report.quality.classified}
          {' · '}{diagnosticLabels.estimated} {report.quality.estimated} · {diagnosticLabels.unresolved} {report.quality.unresolved}
        </Text>
        <Text fontSize="sm" color="gray.400">
          Only members who paid for {year} before 1 October {year} count toward DIF reporting,
          so this total can be lower than the {year} members in Totals per year.
        </Text>
        {!!report.proportional?.total.total && (
          <Text fontSize="sm">In 41+<Text as="span" color="yellow.200">6</Text>=47, 41 uses member data
            (including individual age estimates), and 6 is allocated proportionally.</Text>
        )}
        {unallocated > 0 && (
          <Text fontSize="sm" color="yellow.200">Proportional estimation unavailable for{' '}
            {unallocated} eligible {unallocated === 1 ? 'member' : 'members'} due to insufficient demographic data.</Text>
        )}
      </>}
    </Box>
  )
}

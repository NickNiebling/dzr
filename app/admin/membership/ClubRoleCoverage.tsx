'use client'

import { useEffect, useState } from 'react'
import { Box, Heading, Stat, StatHelpText, StatLabel, StatNumber, SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr } from '@chakra-ui/react'
import type { ClubRoleCoverage as Coverage, CoverageMember } from '@/app/lib/clubRoleCoverage'

const groups = {
  futureOnly: 'Paid for a later year only',
  lapsed: 'Paid for earlier years only',
  neverPaid: 'No payment',
} as const

export default function ClubRoleCoverage() {
  const [data, setData] = useState<Coverage | 'error'>()

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/admin/membership/club-coverage', { signal: controller.signal })
      .then(res => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
      .then(setData)
      .catch(() => { if (!controller.signal.aborted) setData('error') })
    return () => controller.abort()
  }, [])

  if (data === 'error') return <Text role="alert" color="red.300" mb={6}>Could not load club role coverage</Text>
  if (!data) return <Text role="status" mb={6}>Loading club role coverage…</Text>

  const { year, withoutCurrentYear } = data
  const unpaid = (Object.keys(groups) as (keyof typeof groups)[])
    .flatMap(group => withoutCurrentYear[group].map(member => ({ ...member, group })))
  const rows: (CoverageMember & { group: string })[] = [
    ...unpaid.map(row => ({ ...row, group: groups[row.group] })),
    ...data.paidWithoutRole.map(row => ({ ...row, group: `Paid for ${year}, no club role` })),
  ]

  return (
    <Box as="section" borderWidth="1px" borderColor="gray.700" rounded="md" p={5} mb={6}>
      <Heading size="sm" mb={3}>Club role vs. {year} membership</Heading>
      <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4} mb={3}>
        <Stat>
          <StatLabel>Club role holders</StatLabel>
          <StatNumber>{data.roleHolders}</StatNumber>
        </Stat>
        <Stat>
          <StatLabel>Club role, not paid for {year}</StatLabel>
          <StatNumber color={unpaid.length ? 'yellow.200' : undefined}>{unpaid.length}</StatNumber>
          <StatHelpText mb={0}>
            {(Object.keys(groups) as (keyof typeof groups)[]).map(group => `${withoutCurrentYear[group].length} ${groups[group].toLowerCase()}`).join(' · ')}
          </StatHelpText>
        </Stat>
        <Stat>
          <StatLabel>Paid for {year}, no club role</StatLabel>
          <StatNumber color={data.paidWithoutRole.length ? 'yellow.200' : undefined}>{data.paidWithoutRole.length}</StatNumber>
          <StatHelpText mb={0}>Only counts people in the Discord server</StatHelpText>
        </Stat>
      </SimpleGrid>
      {!!rows.length && (
        <Box overflowX="auto">
          <Table size="sm" aria-label="Members whose club role and payments disagree" sx={{ th: { color: 'gray.400' } }}>
            <Thead><Tr><Th>Name</Th><Th>Discord ID</Th><Th>Group</Th><Th>Paid years</Th></Tr></Thead>
            <Tbody>
              {rows.map(row => (
                <Tr key={row.discordId}>
                  <Td>{row.name}</Td>
                  <Td>{row.discordId}</Td>
                  <Td>{row.group}</Td>
                  <Td>{row.coveredYears.join(', ') || '—'}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      )}
    </Box>
  )
}

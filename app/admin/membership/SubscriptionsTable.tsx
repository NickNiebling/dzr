'use client'

import { useCallback, useEffect, useState } from 'react'
import { Badge, Box, Button, Heading, HStack, SimpleGrid, Stat, StatLabel, StatNumber, Table, Tbody, Td, Text, Th, Thead, Tr, useToast } from '@chakra-ui/react'
import type { subscriptionAdminRow } from '@/app/lib/membershipSubscription'

type Row = ReturnType<typeof subscriptionAdminRow>
type Data = { counts: { active: number; pending: number; stopped: number }; yearlyDkk: number; rows: Row[] }

const statusColor: Record<string, string> = { active: 'green', pending: 'yellow', stopped: 'gray' }

function day(iso: string | null) {
  return iso ? iso.slice(0, 10) : '—'
}

function nextCharge(row: Row) {
  if (row.chargeCreatedFor) return `${row.chargeCreatedFor} (created)`
  if (row.nextChargeYear) return `${row.nextChargeYear} (1 Jan)`
  return '—'
}

/** Annual Vipps subscriptions: who has one, what they pay and what happens next. */
export default function SubscriptionsTable() {
  const toast = useToast()
  const [data, setData] = useState<Data | 'error'>()
  const [syncing, setSyncing] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/membership/subscriptions', { cache: 'no-store' })
    setData(res.ok ? await res.json() : 'error')
  }, [])

  useEffect(() => { load().catch(() => setData('error')) }, [load])

  async function syncNow() {
    setSyncing(true)
    try {
      const res = await fetch('/api/cron/membership-subscriptions', { method: 'POST' })
      const result = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(result?.error || `HTTP ${res.status}`)
      toast({ title: `Synced ${result.synced} subscription(s)`, description: result.failed ? `${result.failed} failed; see Sentry` : undefined, status: result.failed ? 'warning' : 'success' })
      await load()
    } catch (err: any) {
      toast({ title: 'Sync failed', description: err?.message, status: 'error' })
    } finally {
      setSyncing(false)
    }
  }

  if (data === 'error') return <Text role="alert" color="red.300" mb={6}>Could not load subscriptions</Text>
  if (!data) return <Text role="status" mb={6}>Loading subscriptions…</Text>

  return (
    <Box as="section" borderWidth="1px" borderColor="gray.700" rounded="md" p={5} mb={6}>
      <HStack justify="space-between" mb={3}>
        <Heading size="sm">Annual subscriptions</Heading>
        <Button size="sm" variant="outline" onClick={syncNow} isLoading={syncing}>Sync now</Button>
      </HStack>
      <SimpleGrid columns={{ base: 2, md: 4 }} spacing={4} mb={3}>
        <Stat><StatLabel>Active</StatLabel><StatNumber>{data.counts.active}</StatNumber></Stat>
        <Stat><StatLabel>Awaiting approval</StatLabel><StatNumber>{data.counts.pending}</StatNumber></Stat>
        <Stat><StatLabel>Stopped</StatLabel><StatNumber>{data.counts.stopped}</StatNumber></Stat>
        <Stat><StatLabel>Yearly DKK (active)</StatLabel><StatNumber>{data.yearlyDkk}</StatNumber></Stat>
      </SimpleGrid>
      <Text fontSize="sm" color="gray.400" mb={3}>
        The bot syncs with Vipps every half hour and creates each year&apos;s charge in December, due 1 January.
      </Text>
      {data.rows.length ? (
        <Box overflowX="auto">
          <Table size="sm" aria-label="Annual subscriptions" sx={{ th: { color: 'gray.400' } }}>
            <Thead>
              <Tr><Th>Name</Th><Th>Status</Th><Th isNumeric>DKK / year</Th><Th>Started</Th><Th>Last paid</Th><Th>Next charge</Th><Th>Failed</Th><Th>Stopped</Th></Tr>
            </Thead>
            <Tbody>
              {data.rows.map(row => (
                <Tr key={row.userId}>
                  <Td>{row.fullName || row.userId}</Td>
                  <Td><Badge colorScheme={statusColor[row.status] || 'gray'}>{row.status}</Badge></Td>
                  <Td isNumeric>{row.amountDkk}</Td>
                  <Td>{day(row.activatedAt || row.createdAt)}</Td>
                  <Td>{row.lastPaidYear ?? '—'}</Td>
                  <Td>{nextCharge(row)}</Td>
                  <Td color={row.failedYears.length ? 'red.300' : undefined}>{row.failedYears.join(', ') || '—'}</Td>
                  <Td>{day(row.stoppedAt)}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      ) : <Text fontSize="sm">No subscriptions yet.</Text>}
    </Box>
  )
}

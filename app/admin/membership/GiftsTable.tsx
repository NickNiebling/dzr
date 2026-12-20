'use client'

import { useEffect, useState } from 'react'
import { Badge, Box, Heading, SimpleGrid, Stat, StatLabel, StatNumber, Table, Tbody, Td, Text, Th, Thead, Tr } from '@chakra-ui/react'

type Row = {
  id: string
  code: string
  status: 'paid' | 'redeemed'
  buyerName: string
  buyerEmail: string
  recipientName: string | null
  amountDkk: number
  years: number[]
  paidAt: string | null
  redeemedBy: string | null
  redeemedAt: string | null
}
type Data = { counts: { sold: number; open: number; redeemed: number }; openDkk: number; rows: Row[] }

function day(iso: string | null) {
  return iso ? iso.slice(0, 10) : '—'
}

/** Gift memberships: what was sold, and which codes are still waiting to be used. */
export default function GiftsTable() {
  const [data, setData] = useState<Data | 'error'>()

  useEffect(() => {
    fetch('/api/admin/membership/gifts', { cache: 'no-store' })
      .then(async (res) => setData(res.ok ? await res.json() : 'error'))
      .catch(() => setData('error'))
  }, [])

  if (data === 'error') return <Text role="alert" color="red.300" mb={6}>Could not load gift memberships</Text>
  if (!data) return <Text role="status" mb={6}>Loading gift memberships…</Text>

  return (
    <Box as="section" borderWidth="1px" borderColor="gray.700" rounded="md" p={5} mb={6}>
      <Heading size="sm" mb={3}>Gift memberships</Heading>
      <SimpleGrid columns={{ base: 2, md: 4 }} spacing={4} mb={3}>
        <Stat><StatLabel>Sold</StatLabel><StatNumber>{data.counts.sold}</StatNumber></Stat>
        <Stat><StatLabel>Not yet redeemed</StatLabel><StatNumber>{data.counts.open}</StatNumber></Stat>
        <Stat><StatLabel>Redeemed</StatLabel><StatNumber>{data.counts.redeemed}</StatNumber></Stat>
        <Stat><StatLabel>DKK not yet redeemed</StatLabel><StatNumber>{data.openDkk}</StatNumber></Stat>
      </SimpleGrid>
      <Text fontSize="sm" color="gray.400" mb={3}>
        A gift becomes an ordinary payment for the recipient when it is redeemed. Until then the money is only here.
      </Text>
      {data.rows.length ? (
        <Box overflowX="auto">
          <Table size="sm" aria-label="Gift memberships" sx={{ th: { color: 'gray.400' } }}>
            <Thead>
              <Tr><Th>Code</Th><Th>Status</Th><Th>Buyer</Th><Th>For</Th><Th>Years</Th><Th isNumeric>DKK</Th><Th>Bought</Th><Th>Redeemed by</Th><Th>Redeemed</Th></Tr>
            </Thead>
            <Tbody>
              {data.rows.map((row) => (
                <Tr key={row.id}>
                  <Td fontFamily="mono">{row.code}</Td>
                  <Td><Badge colorScheme={row.status === 'paid' ? 'yellow' : 'green'}>{row.status === 'paid' ? 'open' : 'redeemed'}</Badge></Td>
                  <Td>{row.buyerName}<Text fontSize="xs" color="gray.400">{row.buyerEmail}</Text></Td>
                  <Td>{row.recipientName || '—'}</Td>
                  <Td>{row.years.join(', ')}</Td>
                  <Td isNumeric>{row.amountDkk}</Td>
                  <Td>{day(row.paidAt)}</Td>
                  <Td>{row.redeemedBy || '—'}</Td>
                  <Td>{day(row.redeemedAt)}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      ) : <Text fontSize="sm">No gift memberships sold yet.</Text>}
    </Box>
  )
}

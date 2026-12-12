import { useState } from 'react'
import { Box, Button, Heading, Text } from '@chakra-ui/react'
import type { ColumnDef, FilterFn } from '@tanstack/react-table'
import DataTable from '@/components/admin/DataTable'
import ZwiftIdCell from '@/components/admin/ZwiftIdCell'
import { issueColumn, useZwiftIssues } from './ZwiftIssues'

type Payment = {
  id: string
  paymentDate: string | null
  paymentYear: number | null
  coversYears?: number[] | null
  coveredThroughYear?: number | null
  fullName?: string
  discordId?: string
  amountDkk?: number | string | null
  status?: string
  zwiftId?: number | string
}

type PaymentsState =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; payments: Payment[] }

const matchesNumber: FilterFn<Payment> = (row, columnId, value) =>
  value === '' || row.getValue(columnId) === value
matchesNumber.resolveFilterValue = (value: string) => value.trim() ? Number(value) : ''

const columns: ColumnDef<Payment>[] = [
  {
    id: 'when',
    header: 'When',
    accessorFn: (payment) => payment.paymentDate ?? undefined,
    cell: ({ getValue }) => getValue<string | undefined>()?.slice(0, 19),
    sortingFn: 'basic',
    sortUndefined: 'last',
  },
  {
    id: 'paymentYear',
    header: 'Payment year',
    accessorFn: (payment) => payment.paymentYear ?? undefined,
    sortingFn: 'basic',
    sortUndefined: 'last',
    filterFn: matchesNumber,
  },
  {
    id: 'coversYears',
    header: 'Covers years',
    accessorFn: ({ coversYears, coveredThroughYear }) =>
      Array.isArray(coversYears) && coversYears.length ? coversYears.join(', ') : String(coveredThroughYear ?? ''),
    sortingFn: 'alphanumeric',
    filterFn: (row, columnId, value: string) => {
      const year = value.trim()
      return !year || row.getValue<string>(columnId).split(', ').includes(year)
    },
  },
  {
    id: 'name',
    header: 'Name',
    accessorFn: (payment) => payment.fullName || payment.discordId || '',
    sortingFn: 'text',
  },
  {
    id: 'amount',
    header: 'Amount',
    accessorFn: ({ amountDkk }) => {
      if (amountDkk == null || String(amountDkk).trim() === '') return undefined
      const amount = Number(amountDkk)
      return Number.isFinite(amount) ? amount : undefined
    },
    sortingFn: 'basic',
    sortUndefined: 'last',
    filterFn: matchesNumber,
  },
  {
    accessorKey: 'status',
    header: 'Status',
    sortingFn: 'text',
    filterFn: 'equalsString',
  },
  {
    id: 'zwiftId',
    cell: ZwiftIdCell,
    header: 'Zwift ID',
    accessorFn: (payment) => String(payment.zwiftId ?? ''),
    sortingFn: 'alphanumeric',
  },
  issueColumn,
]

const filterLabels = {
  paymentYear: 'Payment year',
  coversYears: 'Covers years',
  name: 'Name',
  amount: 'Amount',
  status: 'Status',
  zwiftId: 'Zwift ID',
}

export default function PaymentsTable() {
  const [state, setState] = useState<PaymentsState>({ status: 'idle' })

  const { rows, selector } = useZwiftIssues(state.status === 'loaded' ? state.payments : undefined)

  async function loadPayments() {
    setState({ status: 'loading' })
    try {
      const response = await fetch('/api/admin/membership/payments')
      const body = await response.json().catch(() => null)
      if (!response.ok || !Array.isArray(body?.payments)) {
        throw new Error(body?.error || 'Could not load payments')
      }
      setState({ status: 'loaded', payments: body.payments })
    } catch (error) {
      setState({ status: 'error', message: error instanceof Error ? error.message : 'Could not load payments' })
    }
  }

  return (
    <>
      {state.status === 'loaded' && rows ? (
        <Box w="full">
          <Heading size="sm" mb={3}>Payments</Heading>
          {selector}
          <DataTable
            label="Payments"
            columns={columns}
            data={rows}
            total={state.payments.length}
            filterLabels={filterLabels}
            getRowId={(payment) => payment.id}
            initialSorting={[{ id: 'when', desc: true }]}
          />
        </Box>
      ) : (
        <>
          {state.status === 'error' && <Text role="alert" color="red.300" mb={3}>{state.message}</Text>}
          <Button onClick={loadPayments} isLoading={state.status === 'loading'} loadingText="Loading payments">
            Load payments
          </Button>
        </>
      )}
    </>
  )
}

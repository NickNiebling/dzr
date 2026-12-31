'use client'

import {
  Box, Button, Flex, FormControl, FormLabel, HStack, Input, Select, Stack,
  Table, Tbody, Td, Text, Th, Thead, Tr,
} from '@chakra-ui/react'
import {
  flexRender, getCoreRowModel, getFilteredRowModel, getPaginationRowModel,
  getSortedRowModel, useReactTable,
  type Row, type SortingState, type TableOptions,
} from '@tanstack/react-table'

type DataTableProps<TData> = {
  data: TData[]
  columns: TableOptions<TData>['columns']
  label?: string
  total?: number
  filterLabels?: Record<string, string | { label: string; options: string[] }>
  initialSorting?: SortingState
  getRowId?: TableOptions<TData>['getRowId']
}

function includesText<TData>(row: Row<TData>, columnId: string, query: string) {
  return String(row.getValue(columnId) ?? '').toLowerCase().includes(query)
}
includesText.resolveFilterValue = (value: string) => value.trim().toLowerCase()

export default function DataTable<TData>({
  data, columns, label, total, filterLabels = {}, initialSorting, getRowId,
}: DataTableProps<TData>) {
  const table = useReactTable({
    data,
    columns,
    getRowId,
    defaultColumn: { filterFn: includesText },
    globalFilterFn: includesText,
    initialState: { sorting: initialSorting ?? [], pagination: { pageSize: 25 }, globalFilter: '' },
    enableMultiSort: false,
    enableSortingRemoval: false,
    sortDescFirst: false,
    getColumnCanGlobalFilter: () => true,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  })

  const rows = table.getRowModel().rows
  const pageCount = table.getPageCount()

  return (
    <Stack spacing={4}>
      <Flex gap={3} flexWrap="wrap">
        <FormControl w={{ base: 'full', sm: '12rem' }}>
          <FormLabel fontSize="sm" mb={1}>Search</FormLabel>
          <Input size="sm" bg="gray.900" value={table.getState().globalFilter} onChange={(event) => table.setGlobalFilter(event.target.value)} />
        </FormControl>
        {table.getAllLeafColumns().map((column) => {
          const filter = filterLabels[column.id]
          if (!filter || !column.getCanFilter()) return null
          const value = String(column.getFilterValue() ?? '')
          const update = (text: string) => column.setFilterValue(text.trim() ? text : undefined)
          return (
            <FormControl key={column.id} w={{ base: 'full', sm: typeof filter === 'string' ? '9rem' : 'auto' }}>
              <FormLabel fontSize="sm" mb={1}>{typeof filter === 'string' ? filter : filter.label}</FormLabel>
              {typeof filter === 'string' ? (
                <Input size="sm" bg="gray.900" value={value} onChange={event => update(event.target.value)} />
              ) : (
                <Select size="sm" bg="gray.900" value={value} onChange={event => update(event.target.value)}>
                  <option value="">All</option>
                  {filter.options.map(option => <option key={option}>{option}</option>)}
                </Select>
              )}
            </FormControl>
          )
        })}
      </Flex>

      <Box overflowX="auto">
        <Table size="sm" aria-label={label}>
          <Thead>
            {table.getHeaderGroups().map((group) => (
              <Tr key={group.id}>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted()
                  const sortDirection = sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
                  const content = flexRender(header.column.columnDef.header, header.getContext())
                  return (
                    <Th key={header.id} colSpan={header.colSpan} color="gray.400" aria-sort={sortDirection}>
                      {!header.isPlaceholder && (header.column.getCanSort() ? (
                        <Button
                          variant="unstyled"
                          height="auto"
                          minW={0}
                          fontSize="inherit"
                          letterSpacing="inherit"
                          textTransform="inherit"
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          {content}
                          <Text as="span" ml={1} aria-hidden="true">{sorted === 'asc' ? '↑' : sorted === 'desc' ? '↓' : '↕'}</Text>
                        </Button>
                      ) : content)}
                    </Th>
                  )
                })}
              </Tr>
            ))}
          </Thead>
          <Tbody>
            {rows.map((row) => (
              <Tr key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <Td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</Td>
                ))}
              </Tr>
            ))}
            {rows.length === 0 && (
              <Tr><Td colSpan={table.getVisibleLeafColumns().length}>No records found.</Td></Tr>
            )}
          </Tbody>
        </Table>
      </Box>

      <Flex align="center" justify="space-between" flexWrap="wrap" gap={2}>
        <Text fontSize="sm" role="status">{table.getFilteredRowModel().rows.length} of {total ?? data.length} records</Text>
        {pageCount > 1 && (
          <HStack>
            <Button size="sm" variant="outline" onClick={() => table.previousPage()} isDisabled={!table.getCanPreviousPage()}>Previous</Button>
            <Text fontSize="sm">Page {table.getState().pagination.pageIndex + 1} of {pageCount}</Text>
            <Button size="sm" variant="outline" onClick={() => table.nextPage()} isDisabled={!table.getCanNextPage()}>Next</Button>
          </HStack>
        )}
      </Flex>
    </Stack>
  )
}

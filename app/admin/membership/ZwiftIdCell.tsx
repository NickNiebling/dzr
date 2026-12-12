import { createContext, useContext } from 'react'
import { parseZwiftId } from '@/app/lib/difReportRefresh'
import { Badge, Link } from '@chakra-ui/react'

export const MissingRiderIds = createContext<string[]>([])

export default function ZwiftIdCell({ getValue }: { getValue: () => unknown }) {
  const missing = useContext(MissingRiderIds)
  const raw = String(getValue() ?? '').trim()
  const id = parseZwiftId(raw)
  if (!id) return <>{raw} <Badge colorScheme="red">{raw ? 'Invalid ID' : 'Missing ID'}</Badge></>

  return <>
    {id}{' '}
    <Link isExternal color="blue.300" href={`https://zwiftpower.com/profile.php?z=${id}`} title="ZwiftPower">ZP</Link>{' '}
    <Link isExternal color="blue.300" href={`https://www.zwiftracing.app/riders/${id}`} title="ZwiftRacing.app">ZR</Link>
    {missing.includes(id) && <Badge ml={2} colorScheme="red">Not found on ZR</Badge>}
  </>
}

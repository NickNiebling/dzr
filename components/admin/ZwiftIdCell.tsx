import { Link } from '@chakra-ui/react'
import { parseZwiftId } from '@/app/lib/zwiftId'

export default function ZwiftIdCell({ getValue }: { getValue: () => unknown }) {
  const value = getValue()
  const id = parseZwiftId(value)
  if (!id) return String(value ?? '').trim()

  return <>
    {id}{' '}
    <Link isExternal color="blue.300" href={`https://zwiftpower.com/profile.php?z=${id}`} title="ZwiftPower">ZP</Link>{' '}
    <Link isExternal color="blue.300" href={`https://www.zwiftracing.app/riders/${id}`} title="ZwiftRacing.app">ZR</Link>
  </>
}

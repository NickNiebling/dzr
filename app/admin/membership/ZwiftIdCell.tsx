import { Link } from '@chakra-ui/react'

export default function ZwiftIdCell({ getValue }: { getValue: () => unknown }) {
  const id = String(getValue() ?? '')
  if (!/^\d+$/.test(id)) return id

  return <>
    {id}{' '}
    <Link isExternal color="blue.300" href={`https://zwiftpower.com/profile.php?z=${id}`} title="ZwiftPower">ZP</Link>{' '}
    <Link isExternal color="blue.300" href={`https://www.zwiftracing.app/riders/${id}`} title="ZwiftRacing.app">ZR</Link>
  </>
}

import { Button, Skeleton, Slider, SliderFilledTrack, SliderThumb, SliderTrack, Stack, Text } from '@chakra-ui/react'

type Props = {
  loading: boolean
  settings: { minAmountDkk: number; maxAmountDkk: number } | null
  amount: number | null
  onChange: (amount: number) => void
}

export default function MembershipAmount({ loading, settings, amount, onChange }: Props) {
  if (loading) return <Skeleton height="56px" role="status" aria-label="Henter kontingent" />
  if (!settings || amount == null) {
    return (
      <Stack align="start">
        <Text role="alert" color="red.300">
          {settings ? 'Kontingentet er ikke sat op. Kontakt DZR.' : 'Kunne ikke hente kontingentet.'}
        </Text>
        <Button size="sm" onClick={() => window.location.reload()}>Prøv igen</Button>
      </Stack>
    )
  }

  return (
    <Stack>
      <Text color="white">Vælg beløb ({amount} DKK)</Text>
      <Slider aria-label="Beløb i kroner" min={settings.minAmountDkk} max={settings.maxAmountDkk} value={amount} onChange={onChange}>
        <SliderTrack><SliderFilledTrack /></SliderTrack>
        <SliderThumb />
      </Slider>
    </Stack>
  )
}

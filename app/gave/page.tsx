'use client'

import MembershipAmount from '@/components/MembershipAmount'
import React from 'react'
import {
  Box,
  Button,
  Container,
  FormControl,
  FormHelperText,
  FormLabel,
  Heading,
  HStack,
  Icon,
  Input,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react'
import { GiPresent } from 'react-icons/gi'
import { track } from '@vercel/analytics'

type PaymentOption = { id: string; label?: string; coversYears?: number[] }
type SettingsResponse = { minAmountDkk: number; maxAmountDkk: number; defaultAmountDkk: number | null; paymentOptions: PaymentOption[] }

export default function GiftPage() {
  const [loading, setLoading] = React.useState(true)
  const [settings, setSettings] = React.useState<SettingsResponse | null>(null)
  const [chosenAmount, setAmount] = React.useState<number | null>(null)
  const amount = chosenAmount ?? settings?.defaultAmountDkk ?? null
  const [selectedOptionId, setSelectedOptionId] = React.useState('')
  const [buyerName, setBuyerName] = React.useState('')
  const [buyerEmail, setBuyerEmail] = React.useState('')
  const [recipientName, setRecipientName] = React.useState('')
  const [message, setMessage] = React.useState('')
  const [error, setError] = React.useState('')
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    let ignore = false
    fetch('/api/membership/settings', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SettingsResponse | null) => {
        if (ignore) return
        if (data?.paymentOptions?.length) {
          // Newest year first, and the option covering most years first among those, so in
          // December "2026/2027" leads and is chosen: the gift starts as soon as it is redeemed.
          const lastYear = (o: PaymentOption) => Math.max(0, ...(o.coversYears || []))
          const options = [...data.paymentOptions].sort(
            (a, b) => lastYear(b) - lastYear(a) || (b.coversYears?.length || 0) - (a.coversYears?.length || 0),
          )
          setSettings({ ...data, paymentOptions: options })
          setSelectedOptionId(String(options[0]?.id || ''))
        }
      })
      .catch(() => null)
      .finally(() => { if (!ignore) setLoading(false) })
    track('gift_view')
    return () => { ignore = true }
  }, [])

  async function startPayment() {
    if (amount == null) return
    setError('')
    if (!buyerName.trim()) return setError('Skriv dit navn')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail.trim())) return setError('Skriv en gyldig e-mail')
    if (!selectedOptionId) return setError('Vælg hvilket år gaven skal dække')
    try {
      setSaving(true)
      track('gift_payment_started')
      const res = await fetch('/api/gift/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amountDkk: amount, buyerName, buyerEmail, recipientName, message, selectedOptionId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.url) throw new Error(data?.error || 'Kunne ikke starte betalingen')
      window.location.href = String(data.url)
    } catch (err: any) {
      setError(err?.message || 'Kunne ikke starte betalingen')
      setSaving(false)
    }
  }

  const options = settings?.paymentOptions || []

  return (
    <Container maxW="3xl" py={10}>
      <Stack spacing={6}>
        <HStack spacing={3}>
          <Icon as={GiPresent} boxSize={10} color="red.400" />
          <Heading color="white">Giv et DZR-medlemskab i gave</Heading>
        </HStack>
        <Stack spacing={2}>
          <Text color="gray.300">
            Kender du en, der kører på Zwift? DZR er en basisklub under DCU. Med et klubmedlemskab kan de køre
            DCU E-Serien, få en gratis DCU basislicens og købe klippekort til DCU&apos;s licensløb. Samtidig støtter de DZR-fællesskabet.
          </Text>
          <Text color="gray.400" fontSize="sm">
            Fællesskabet og vores andre løbsserier er åbne for alle, også uden medlemskab.
          </Text>
        </Stack>
        <Box borderWidth="1px" borderColor="gray.700" borderRadius="md" bg="gray.900" p={4}>
          <Stack spacing={1} color="gray.300" fontSize="sm">
            <Text color="white" fontWeight="bold">Sådan virker det</Text>
            <Text>1. Du betaler med MobilePay.</Text>
            <Text>2. Du får et gavekort med en kode, som du kan printe, tage et billede af eller sende videre.</Text>
            <Text>3. Modtageren melder sig ind på dzrracingseries.com/join og bruger koden i stedet for at betale. Er de allerede medlem, bruger de koden under Mine sider.</Text>
          </Stack>
        </Box>

        <Box borderWidth="1px" borderColor="gray.700" borderRadius="md" bg="gray.900" p={5}>
          <Stack spacing={4}>
            <FormControl>
              <FormLabel color="white">Gaven dækker</FormLabel>
              <HStack wrap="wrap" spacing={3}>
                {options.map((opt) => (
                  <Button key={opt.id} variant={selectedOptionId === opt.id ? 'solid' : 'outline'} onClick={() => setSelectedOptionId(opt.id)} colorScheme="red">
                    {opt.label || opt.id}
                  </Button>
                ))}
              </HStack>
            </FormControl>
            <FormControl>
              <FormLabel color="white">Til (valgfrit)</FormLabel>
              <Input value={recipientName} onChange={(e) => setRecipientName(e.target.value)} maxLength={80} bg="white" color="black" placeholder="Modtagerens navn" />
            </FormControl>
            <FormControl>
              <FormLabel color="white">Hilsen på gavekortet (valgfrit)</FormLabel>
              <Textarea value={message} onChange={(e) => setMessage(e.target.value)} maxLength={300} bg="white" color="black" placeholder="Glædelig jul! Vi ses i E-Serien." />
            </FormControl>
            <FormControl>
              <FormLabel color="white">Dit navn</FormLabel>
              <Input value={buyerName} onChange={(e) => setBuyerName(e.target.value)} maxLength={100} bg="white" color="black" />
            </FormControl>
            <FormControl>
              <FormLabel color="white">Din e-mail</FormLabel>
              <Input type="email" value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} maxLength={200} bg="white" color="black" />
              <FormHelperText color="gray.400">Bruges kun, hvis vi skal hjælpe dig med gavekortet.</FormHelperText>
            </FormControl>
            <MembershipAmount loading={loading} settings={settings} amount={amount} onChange={setAmount} />
            {error ? <Text role="alert" color="red.300">{error}</Text> : null}
            <Button
              onClick={startPayment}
              isLoading={saving}
              isDisabled={loading || amount == null || !selectedOptionId}
              variant="unstyled"
              h="auto"
              p={0}
              _hover={{ opacity: 0.95 }}
              _active={{ transform: 'translateY(1px)' }}
              aria-label="Betal med MobilePay"
            >
              <Box as="img" src="/general/mobilepay-pay-primary-dk.svg" alt="Betal med MobilePay" w="100%" maxW="340px" />
            </Button>
            <Text color="gray.500" fontSize="xs">
              Gavekortet gælder for den valgte periode og refunderes ikke, jf. foreningens vedtægter §5.
            </Text>
          </Stack>
        </Box>
      </Stack>
    </Container>
  )
}

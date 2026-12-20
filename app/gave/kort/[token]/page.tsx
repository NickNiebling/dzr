'use client'

import React from 'react'
import { Box, Button, Container, Heading, HStack, Image, Skeleton, Spinner, Stack, Text, useClipboard } from '@chakra-ui/react'
import { track } from '@vercel/analytics'
import { useParams } from 'next/navigation'

type Card = {
  status: 'created' | 'initiated' | 'paid' | 'failed' | 'redeemed'
  code: string | null
  recipientName: string | null
  message: string | null
  buyerName: string
  coversYears: number[]
  optionLabel: string
  redeemed: boolean
}

// Only the card itself is printed, without the site's header and buttons.
const PRINT_CSS = `
@media print {
  body * { visibility: hidden !important; }
  #gift-card, #gift-card * { visibility: visible !important; }
  #gift-card { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
`

export default function GiftCardPage() {
  const { token } = useParams<{ token: string }>()
  const [card, setCard] = React.useState<Card | null>(null)
  const [error, setError] = React.useState('')
  const [gaveUp, setGaveUp] = React.useState(false)
  const [pageUrl, setPageUrl] = React.useState('')
  const { onCopy, hasCopied } = useClipboard(pageUrl)

  React.useEffect(() => { setPageUrl(window.location.href) }, [])

  React.useEffect(() => {
    let ignore = false
    let timer: ReturnType<typeof setTimeout> | null = null
    async function load(attemptsLeft: number) {
      try {
        const res = await fetch(`/api/gift/card/${encodeURIComponent(token)}`, { cache: 'no-store' })
        const data = await res.json().catch(() => ({}))
        if (ignore) return
        if (!res.ok) { setError(data?.error || 'Kunne ikke hente gavekortet'); return }
        setCard(data as Card)
        if (data.status === 'paid') track('gift_card_view')
        // Settlement is asynchronous: keep asking for a while after MobilePay returns.
        if (data.status === 'created' || data.status === 'initiated') {
          if (attemptsLeft > 0) timer = setTimeout(() => load(attemptsLeft - 1), 3000)
          else setGaveUp(true)
        }
      } catch {
        if (ignore) return
        if (attemptsLeft > 0) timer = setTimeout(() => load(attemptsLeft - 1), 3000)
        else setError('Kunne ikke hente gavekortet. Genindlæs siden.')
      }
    }
    load(20)
    return () => { ignore = true; if (timer) clearTimeout(timer) }
  }, [token])

  if (error) {
    return (
      <Container maxW="3xl" py={10}>
        <Text color="red.300" role="alert">{error}</Text>
      </Container>
    )
  }
  if (!card) return <Container maxW="3xl" py={10}><Skeleton height="320px" role="status" aria-label="Henter gavekort" /></Container>

  if (card.status === 'failed') {
    return (
      <Container maxW="3xl" py={10}>
        <Stack spacing={4}>
          <Heading color="white" size="lg">Betalingen blev ikke gennemført</Heading>
          <Text color="gray.300">Der er ikke trukket penge. Du kan prøve igen.</Text>
          <Button as="a" href="/gave" colorScheme="red" alignSelf="start">Prøv igen</Button>
        </Stack>
      </Container>
    )
  }

  if (card.status === 'created' || card.status === 'initiated') {
    return (
      <Container maxW="3xl" py={10}>
        <Stack spacing={4}>
          {gaveUp ? (
            <>
              <Text color="orange.300">Betalingen er endnu ikke bekræftet. Genindlæs siden om lidt.</Text>
              <Text color="gray.400" fontSize="sm">Gem linket til denne side. Hvis du har betalt, vises gavekortet her, så snart MobilePay har bekræftet betalingen.</Text>
              <Button onClick={() => window.location.reload()} alignSelf="start">Genindlæs</Button>
            </>
          ) : (
            <HStack><Spinner color="orange.300" size="sm" /><Text color="orange.300">Bekræfter betaling…</Text></HStack>
          )}
        </Stack>
      </Container>
    )
  }

  const years = [...card.coversYears].sort((a, b) => a - b)
  const yearText = years.length > 1 ? `${years[0]}–${years[years.length - 1]}` : String(years[0] ?? card.optionLabel)

  return (
    <Container maxW="3xl" py={10}>
      <style>{PRINT_CSS}</style>
      <Stack spacing={6}>
        {card.redeemed ? (
          <Text color="green.300" fontWeight="bold">Gavekortet er indløst. Tak fordi du gav DZR videre!</Text>
        ) : (
          <Stack spacing={1}>
            <Heading color="white" size="lg">Tak! Her er dit gavekort</Heading>
            <Text color="gray.300">
              Print det, tag et billede, eller send linket til denne side. Gem linket, det er din kvittering.
            </Text>
          </Stack>
        )}

        <Box
          id="gift-card"
          bg="white"
          color="gray.900"
          borderRadius="xl"
          boxShadow="xl"
          overflow="hidden"
          opacity={card.redeemed ? 0.6 : 1}
        >
          <Box bg="#ad1a2d" px={8} py={5}>
            <HStack justify="space-between" align="center">
              <Image src="/general/DZR_logo.svg" alt="Danish Zwift Racers" h="56px" />
              <Text color="white" fontSize="2xl" fontWeight="black" letterSpacing="wider">GAVEKORT</Text>
            </HStack>
          </Box>
          <Stack spacing={4} px={8} py={7}>
            {card.recipientName ? <Text fontSize="xl">Til <b>{card.recipientName}</b></Text> : null}
            <Text fontSize="lg">Et klubmedlemskab af <b>Danish Zwift Racers</b> for <b>{yearText}</b></Text>
            {card.message ? <Text fontStyle="italic" whiteSpace="pre-wrap">“{card.message}”</Text> : null}
            <Text color="gray.600">Fra {card.buyerName}</Text>
            <Box borderWidth="2px" borderStyle="dashed" borderColor="gray.400" borderRadius="md" py={4} textAlign="center">
              <Text fontSize="sm" color="gray.600">Din kode</Text>
              <Text fontFamily="mono" fontSize="3xl" fontWeight="bold" letterSpacing="widest">{card.code}</Text>
            </Box>
            <Text fontSize="sm" color="gray.700">
              Sådan bruger du gaven: Gå til <b>dzrracingseries.com/join</b>, log ind med Discord, og skriv koden under
              &quot;Har du et gavekort?&quot;. Er du allerede medlem, bruger du koden under Mine sider → Medlemskab.
            </Text>
          </Stack>
        </Box>

        {!card.redeemed ? (
          <HStack spacing={3} wrap="wrap">
            <Button colorScheme="red" onClick={() => window.print()}>Print gavekort</Button>
            <Button variant="outline" color="white" borderColor="whiteAlpha.400" onClick={onCopy}>
              {hasCopied ? 'Link kopieret' : 'Kopiér link'}
            </Button>
          </HStack>
        ) : null}
      </Stack>
    </Container>
  )
}

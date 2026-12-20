'use client'

import MembershipAmount from '@/components/MembershipAmount'
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Box,
  Button,
  Container,
  FormControl,
  FormLabel,
  Heading,
  HStack,
  Input,
  Stack,
  Text,
  useToast,
  SimpleGrid,
  Accordion,
  AccordionItem,
  AccordionButton,
  AccordionPanel,
  AccordionIcon,
  List,
  ListItem,
} from '@chakra-ui/react'
import { resolveMembershipOffer, offerText, renewalText } from '@/app/lib/membershipOffer'
import { useMembershipDate, fetchMembershipSettings, type MembershipSettings } from '@/app/lib/useMembershipDate'
import LoadingSpinnerMemb from '@/components/LoadingSpinnerMemb'

function MembershipContent() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const toast = useToast()
  const qp = useSearchParams()

  const [loadingSettings, setLoadingSettings] = useState(true)
  const [settings, setSettings] = useState<MembershipSettings | null>(null)
  const [summary, setSummary] = useState<{ currentStatus: string; coveredThroughYear: number | null; fullName: string | null; coveredYears?: number[] } | null>(null)
  const today = useMembershipDate(settings?.serverTime)
  const coveredYears = new Set(summary?.coveredYears)
  const isActiveClub = coveredYears.has(Number(today.slice(0, 4)))
  const [savedFirstName, ...surname] = (summary?.fullName ?? '').trim().split(/\s+/)
  const savedLastName = surname.join(' ')
  const subscriptionOffer = settings && summary
    ? resolveMembershipOffer(today, settings.renewalDate, coveredYears, 'subscription')
    : null
  const offer = settings && summary
    ? resolveMembershipOffer(today, settings.renewalDate, coveredYears)
    : null
  const canPay = Boolean(offer?.coversYears.length)
  const [chosenAmount, setAmount] = useState<number | null>(null)
  const amount = chosenAmount ?? settings?.defaultAmountDkk ?? null
  const [firstName, setFirstName] = useState<string>('')
  const [lastName, setLastName] = useState<string>('')
  const [loading, setLoading] = useState<'stop' | 'subscription' | 'payment' | null>(null)
  const [subscription, setSubscription] = useState<{ status: string; amountDkk: number; confirmationUrl: string | null; nextChargeDate: string | null; nextChargeYear: number | null } | null>(null)
  const subscriptionRequest = useRef(0)

  const hasSubscription = subscription && subscription.status !== 'stopped'
  const [giftCode, setGiftCode] = useState('')
  const [redeeming, setRedeeming] = useState(false)

  async function redeemGiftCode() {
    if (!giftCode.trim()) {
      toast({ title: 'Skriv koden fra gavekortet', status: 'warning' })
      return
    }
    setRedeeming(true)
    try {
      const res = await fetch('/api/membership/gift/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: giftCode }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Kunne ikke indløse gavekortet')
      setGiftCode('')
      toast({ title: 'Gavekortet er indløst', description: `Dit medlemskab gælder til og med ${data.coveredThroughYear}.`, status: 'success' })
      const s = await fetch('/api/membership/summary', { cache: 'no-store' })
      if (s.ok) setSummary(await s.json())
    } catch (err: any) {
      toast({ title: 'Gavekort', description: err?.message || 'Kunne ikke indløse gavekortet', status: 'error', duration: 8000 })
    } finally {
      setRedeeming(false)
    }
  }

  const refreshSubscription = useCallback(async () => {
    const request = ++subscriptionRequest.current
    try {
      const res = await fetch('/api/membership/subscription', { cache: 'no-store' })
      if (!res.ok) return null
      const b = await res.json()
      if (request !== subscriptionRequest.current) return null
      setSubscription(b?.subscription ?? null)
      return b?.subscription ?? null
    } catch {
      return null
    }
  }, [])

  async function refreshSummary() {
    try {
      const res = await fetch('/api/membership/summary', { cache: 'no-store' })
      if (!res.ok) return
      const b = await res.json()
      setSummary(b)
    } catch {}
  }

  useEffect(() => {
    const statusParam = qp?.get('status')
    if (statusParam === 'success') {
      toast({ title: 'Payment successful', status: 'success' })
      refreshSummary()
      router.replace('/members-zone/my-pages?tab=1')
    } else if (statusParam === 'cancelled') {
      toast({ title: 'Payment cancelled', status: 'info' })
      router.replace('/members-zone/my-pages?tab=1')
    }
  }, [qp, toast, router])

  // Back from MobilePay can restore the page with the original button still spinning.
  useEffect(() => {
    if (!session) return
    async function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted) return
      await refreshSubscription()
      setLoading(null)
      await refreshSummary()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [session, refreshSubscription])

  // Handle return from Vipps Checkout API
  useEffect(() => {
    const ref = qp?.get('checkoutReference')
    if (!ref) return
    const refStr = String(ref)
    let ignore = false
    async function confirmCheckout() {
      try {
        const res = await fetch(`/api/membership/vipps-checkout/confirm?reference=${encodeURIComponent(refStr)}`, { cache: 'no-store' })
        const data = await res.json().catch(() => ({} as any))
        if (!res.ok) throw new Error(data?.error || 'Failed to confirm payment')
        if (ignore) return
        if (data?.status === 'succeeded') {
          toast({ title: 'Betaling gennemført', status: 'success' })
          await refreshSummary()
          router.replace('/members-zone/my-pages?tab=1')
        } else if (data?.status === 'failed') {
          toast({ title: 'Betaling mislykkedes', status: 'error' })
          router.replace('/members-zone/my-pages?tab=1')
        } else {
          toast({ title: 'Betaling afventer', description: 'Hvis du lige har betalt, kan det tage et øjeblik. Prøv at genindlæse siden.', status: 'info' })
          router.replace('/members-zone/my-pages?tab=1')
        }
      } catch (err: any) {
        if (ignore) return
        toast({ title: 'Fejl', description: err?.message || 'Bekræftelse mislykkedes', status: 'error' })
        router.replace('/members-zone/my-pages?tab=1')
      }
    }
    confirmCheckout()
    return () => { ignore = true }
  }, [qp, toast, router])

  const returningFromMobilePay = qp?.get('subscription') === 'return'
  useEffect(() => {
    let ignore = false
    async function load() {
      try {
        const [settingsData, summaryResponse, sub] = await Promise.all([
          fetchMembershipSettings(),
          fetch('/api/membership/summary', { cache: 'no-store' }),
          refreshSubscription(),
        ])
        if (!ignore) {
          setSettings(settingsData)
          if (summaryResponse.ok) {
            const b = await summaryResponse.json()
            setSummary(b)
          }
          if (returningFromMobilePay) {
            if (sub?.status === 'active') {
              toast({ title: 'Automatisk fornyelse er aktiv', status: 'success' })
              await refreshSummary()
            } else if (sub?.status === 'pending') {
              toast({ title: 'Afventer godkendelse', description: 'Godkend aftalen i MobilePay. Det kan tage et øjeblik.', status: 'info' })
            } else {
              toast({ title: 'Aftalen blev ikke godkendt', status: 'error' })
            }
            router.replace('/members-zone/my-pages?tab=1')
          }
        }
      } catch {
        if (!ignore) setSettings(null)
      } finally {
        if (!ignore) setLoadingSettings(false)
      }
    }
    if (session) load()
    return () => { ignore = true }
  }, [session, returningFromMobilePay, refreshSubscription, router, toast])

  const expiryDateText = useMemo(() => {
    const y = summary?.coveredThroughYear
    if (!y || typeof y !== 'number') return '—'
    const d = new Date(Date.UTC(y, 11, 31))
    const day = String(d.getUTCDate()).padStart(2, '0')
    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    const month = monthNames[d.getUTCMonth()]
    return `${day} ${month} ${y}`
  }, [summary])

  const rangeText = useMemo(() => {
    const min = settings?.minAmountDkk
    const max = settings?.maxAmountDkk
    if (typeof min === 'number' && typeof max === 'number') {
      return ` Kontingentet er valgfrit mellem ${min} og ${max} DKK.`
    }
    return ''
  }, [settings])

  if (status === 'loading') return <LoadingSpinnerMemb />
  if (!session) {
    return (
      <Box px={6} py={8} color={'white'}>
        <Heading size="md" mb={4}>Membership</Heading>
        <Text mb={2}>You are not logged in.</Text>
      </Box>
    )
  }

  async function stopRenewal() {
    const pending = subscription?.status === 'pending'
    if (!window.confirm(pending
      ? 'Stop tilmeldingen? Du kan starte en ny med det samme. Godkend ikke den gamle anmodning i MobilePay.'
      : 'Stop automatisk fornyelse? Dit nuværende medlemskab gælder stadig perioden ud.')) return
    try {
      setLoading('stop')
      const res = await fetch('/api/membership/subscription', { method: 'DELETE' })
      const data = await res.json().catch(() => ({} as any))
      if (!res.ok) throw new Error(data?.error || 'Kunne ikke stoppe abonnement')
      toast({ title: pending ? 'Tilmeldingen er stoppet' : 'Automatisk fornyelse er stoppet', status: 'success' })
      setSubscription(null)
      await refreshSubscription()
    } catch (err: any) {
      toast({ title: 'Fejl', description: err?.message, status: 'error' })
    } finally {
      setLoading(null)
    }
  }

  async function startCheckout(autoRenew: boolean) {
    const checkoutOffer = autoRenew ? subscriptionOffer : offer
    if (loadingSettings || amount == null || !checkoutOffer || (!checkoutOffer.coversYears.length && !(autoRenew && isActiveClub))) return
    try {
      setLoading(autoRenew ? 'subscription' : 'payment')
      const first = savedFirstName || firstName.trim()
      const last = savedLastName || lastName.trim()
      const fullName = `${first} ${last}`
      if (!first || !last) {
        throw new Error('Please enter first and last name')
      }
      const url = autoRenew ? '/api/membership/subscription' : '/api/membership/vipps-checkout'
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountDkk: amount, fullName, expectedYears: checkoutOffer.coversYears,
          expectedRenewalYear: autoRenew ? checkoutOffer.firstRenewalYear : undefined,
        }),
      })
      const data = await res.json()
      if (res.status === 409) {
        setSettings(await fetchMembershipSettings())
        await refreshSubscription()
        await refreshSummary()
      }
      if (!res.ok) throw new Error(data?.error || 'Kunne ikke starte betaling')
      window.location.assign(data.url)
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'Checkout failed', status: 'error' })
      setLoading(null)
    }
  }

  return (
    <Container maxW={{ base: '95vw', sm: '80vw', md: '70vw' }}>
      <Stack spacing={4} textAlign={'left'}>
        <Heading color={'white'}>Membership</Heading>
        <Text color={'white'}>
          Her kan du se din medlemsstatus og betale kontingent.{rangeText}
        </Text>

        {/* Status card matching Profile page styling */}
        <Box borderWidth={'1px'} borderColor={'white'} borderRadius={'md'} p={4}>
          <Heading size="sm" color={'white'} mb={4}>Nuværende medlemskab</Heading>
          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
            <Box>
              <Text fontWeight="bold" mb={1} color={'white'}>Status</Text>
              <Text color={'white'}>{isActiveClub ? 'Club member' : 'Community Member'}</Text>
            </Box>
            <Box>
              <Text fontWeight="bold" mb={1} color={'white'}>Udløbsdato</Text>
              <Text color={'white'}>{expiryDateText}</Text>
            </Box>
          </SimpleGrid>
        </Box>

        {/* Terms and Conditions */}
        <Box borderWidth="1px" borderColor="gray.600" borderRadius="md" bg="gray.800">
          <Accordion allowToggle>
            <AccordionItem border="none">
              <h2>
                <AccordionButton _hover={{ bg: 'gray.700' }} py={4}>
                  <HStack flex="1" textAlign="left" spacing={3}>
                    <Box color="gray.400" fontSize="xl">ℹ️</Box>
                    <Text color="white" fontWeight="bold" fontSize="md">
                      Vilkår for medlemskab
                    </Text>
                  </HStack>
                  <AccordionIcon color="white" />
                </AccordionButton>
              </h2>
              <AccordionPanel pb={4} color="gray.300" fontSize="sm" lineHeight="tall">
                <Text mb={2}>
                  Ved betaling af kontingent accepterer du følgende vilkår:
                </Text>
                <List spacing={2} ml={4}>
                  <ListItem>
                    • Medlemskabet gælder for den viste periode og refunderes ikke ved opsigelse i denne periode
                  </ListItem>
                  <ListItem>
                    • Medlemskabet udløber automatisk ved periodens afslutning uden yderligere forpligtelser
                  </ListItem>
                  <ListItem>
                    • Betalt kontingent refunderes ikke, jf. foreningens vedtægter §5
                  </ListItem>
                  <ListItem>
                    • Som klubmedlem har du stemmeret på generalforsamlinger
                  </ListItem>
                  <ListItem>
                    • Vælger du automatisk fornyelse, trækkes det valgte beløb via MobilePay hver januar, indtil du stopper aftalen her eller i MobilePay
                  </ListItem>
                </List>
              </AccordionPanel>
            </AccordionItem>
          </Accordion>
        </Box>

        <Box borderWidth={'1px'} borderColor={'white'} borderRadius={'md'} p={4}>
          <Heading size="sm" color={'white'} mb={4}>Betal kontingent</Heading>
          {!loadingSettings && !summary && <Button onClick={() => window.location.reload()}>Kunne ikke hente medlemsstatus. Prøv igen</Button>}
          {offer && !hasSubscription && (
            <Text color="white" mb={4} aria-live="polite">{offerText(offer)}</Text>
          )}
          <Stack spacing={4} maxW={{ base: '100%', md: '720px' }}>
            {!hasSubscription && subscriptionOffer && !savedLastName && (
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                {!savedFirstName && (
                  <FormControl>
                    <FormLabel color={'white'}>Fornavn</FormLabel>
                    <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} bg="white" color="black" />
                  </FormControl>
                )}
                <FormControl>
                  <FormLabel color={'white'}>Efternavn</FormLabel>
                  <Input value={lastName} onChange={(e) => setLastName(e.target.value)} bg="white" color="black" />
                </FormControl>
              </SimpleGrid>
            )}
            {!hasSubscription && (
              <MembershipAmount loading={loadingSettings} settings={settings} amount={amount} onChange={setAmount} />
            )}
            {hasSubscription ? (
              <Box borderWidth="1px" borderColor={subscription.status === 'active' ? 'green.400' : 'whiteAlpha.500'} borderRadius="md" p={3}>
                <Text color="white" fontWeight="bold" mb={1}>Automatisk fornyelse</Text>
                {subscription.status === 'active' ? (
                  <Text color="white" mb={2}>
                    Du betaler {subscription.amountDkk} kr. om året.
                    {subscription.nextChargeDate ? ` Næste træk for medlemsåret ${subscription.nextChargeYear} er i ${new Date(subscription.nextChargeDate).toLocaleDateString('da-DK', { month: 'long', year: 'numeric', timeZone: 'UTC' })}.` : ''}
                  </Text>
                ) : (
                  <Text color="white" mb={2}>
                    Din tilmelding til automatisk betaling på {subscription.amountDkk} kr. om året afventer godkendelse i MobilePay.
                    {!subscription.confirmationUrl && ' Hvis du ikke kan finde anmodningen, kan du stoppe tilmeldingen og starte igen.'}
                  </Text>
                )}
                <HStack wrap="wrap" spacing={3}>
                  {subscription.status === 'pending' && subscription.confirmationUrl && loading !== 'stop' && (
                    <Button as="a" href={subscription.confirmationUrl} colorScheme="red" referrerPolicy="no-referrer">
                      Fortsæt i MobilePay
                    </Button>
                  )}
                  <Button size="sm" variant="outline" color="white" onClick={stopRenewal} isLoading={loading === 'stop'}>
                    {subscription.status === 'pending' ? 'Stop tilmelding' : 'Stop abonnement'}
                  </Button>
                </HStack>
              </Box>
            ) : subscriptionOffer && amount != null ? (
              <Stack spacing={2} borderWidth="2px" borderColor="red.500" borderRadius="md" p={3}>
                <Text fontWeight="bold" color="white">Slip for at huske kontingentet</Text>
                <Text id="renewal-details" color="white" aria-live="polite" aria-atomic="true">
                  {renewalText(subscriptionOffer, amount)}
                </Text>
                <Button
                  colorScheme="red"
                  aria-describedby="renewal-details renewal-note"
                  onClick={() => startCheckout(true)}
                  isDisabled={loading !== null || loadingSettings || (!subscriptionOffer.coversYears.length && !isActiveClub)}
                  isLoading={loading === 'subscription'}
                  whiteSpace="normal"
                  height="auto"
                  py={3}
                >
                  Tilmeld automatisk betaling med MobilePay
                </Button>
                <Text id="renewal-note" color="whiteAlpha.700" fontSize="sm">
                  Godkend i MobilePay. Du kan stoppe aftalen når som helst.
                </Text>
              </Stack>
            ) : null}
            {!hasSubscription && canPay && (
              <HStack>
                <Button
                  onClick={() => startCheckout(false)}
                  isDisabled={loading !== null || loadingSettings || amount == null}
                  isLoading={loading === 'payment'}
                  colorScheme="red"
                >
                  Betal
                </Button>
              </HStack>
            )}
          </Stack>
        </Box>

        <Box borderWidth={'1px'} borderColor={'white'} borderRadius={'md'} p={4}>
          <Heading size="sm" color={'white'} mb={2}>Indløs gavekort</Heading>
          <Text color={'white'} mb={4}>Har du fået et DZR-medlemskab i gave? Skriv koden fra gavekortet her.</Text>
          <HStack align="start" wrap="wrap" spacing={3}>
            <Input
              value={giftCode}
              onChange={(e) => setGiftCode(e.target.value)}
              placeholder="DZR-XXXX-XXXX"
              aria-label="Kode fra gavekortet"
              autoCapitalize="characters"
              fontFamily="mono"
              bg="white"
              color="black"
              maxW="260px"
            />
            <Button colorScheme="red" onClick={redeemGiftCode} isLoading={redeeming}>Indløs</Button>
          </HStack>
        </Box>
      </Stack>
    </Container>
  )
}

export default function MembershipPage() {
  return (
    <Suspense fallback={<LoadingSpinnerMemb/>}>
      <MembershipContent />
    </Suspense>
  )
}



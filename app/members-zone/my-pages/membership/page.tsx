'use client'

import MembershipAmount from '@/components/MembershipAmount'
import React, { Suspense, useEffect, useMemo, useState } from 'react'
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
  Checkbox,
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
  const [autoRenew, setAutoRenew] = useState(false)
  const subscriptionOffer = settings && summary
    ? resolveMembershipOffer(today, settings.renewalDate, coveredYears, 'subscription')
    : null
  const offer = autoRenew ? subscriptionOffer : settings && summary
    ? resolveMembershipOffer(today, settings.renewalDate, coveredYears)
    : null
  const canPay = Boolean(offer?.coversYears.length)
  const [chosenAmount, setAmount] = useState<number | null>(null)
  const amount = chosenAmount ?? settings?.defaultAmountDkk ?? null
  const [firstName, setFirstName] = useState<string>('')
  const [lastName, setLastName] = useState<string>('')
  const [loading, setLoading] = useState<boolean>(false)
  const [subscription, setSubscription] = useState<{ status: string; amountDkk: number; nextChargeDate: string | null; nextChargeYear: number | null } | null>(null)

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

  async function refreshSubscription() {
    try {
      const res = await fetch('/api/membership/subscription', { cache: 'no-store' })
      if (!res.ok) return null
      const b = await res.json()
      setSubscription(b?.subscription ?? null)
      return b?.subscription ?? null
    } catch {
      return null
    }
  }

  async function refreshSummary() {
    try {
      const res = await fetch('/api/membership/summary', { cache: 'no-store' })
      if (!res.ok) return
      const b = await res.json()
      setSummary(b)
      if (b?.fullName) {
        const parts = String(b.fullName).trim().split(/\s+/)
        setFirstName(parts[0] || '')
        setLastName(parts.slice(1).join(' ') || '')
      }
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

  // Handle return from a MobilePay subscription approval
  useEffect(() => {
    if (qp?.get('subscription') !== 'return') return
    let ignore = false
    refreshSubscription().then(async (sub) => {
      if (ignore) return
      if (sub?.status === 'active') {
        toast({ title: 'Automatisk fornyelse er aktiv', status: 'success' })
        await refreshSummary()
      } else if (sub?.status === 'pending') {
        toast({ title: 'Afventer godkendelse', description: 'Godkend aftalen i MobilePay. Det kan tage et øjeblik.', status: 'info' })
      } else {
        toast({ title: 'Aftalen blev ikke godkendt', status: 'error' })
      }
      router.replace('/members-zone/my-pages?tab=1')
    })
    return () => { ignore = true }
  }, [qp, toast, router])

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

  useEffect(() => {
    let ignore = false
    async function load() {
      try {
        const [settingsData, summaryResponse] = await Promise.all([
          fetchMembershipSettings(),
          fetch('/api/membership/summary', { cache: 'no-store' }),
        ])
        if (!ignore) {
          setSettings(settingsData)
          if (summaryResponse.ok) {
            const b = await summaryResponse.json()
            setSummary(b)
            if (b?.fullName) {
              const parts = String(b.fullName).trim().split(/\s+/)
              setFirstName(parts[0] || '')
              setLastName(parts.slice(1).join(' ') || '')
            }
          }
        }
      } catch {
        if (!ignore) setSettings(null)
      } finally {
        if (!ignore) setLoadingSettings(false)
      }
    }
    if (session) {
      load()
      refreshSubscription()
    }
    return () => { ignore = true }
  }, [session])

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
    if (!window.confirm('Stop automatisk fornyelse? Dit nuværende medlemskab gælder stadig perioden ud.')) return
    try {
      setLoading(true)
      const res = await fetch('/api/membership/subscription', { method: 'DELETE' })
      const data = await res.json().catch(() => ({} as any))
      if (!res.ok) throw new Error(data?.error || 'Kunne ikke stoppe abonnement')
      toast({ title: 'Automatisk fornyelse er stoppet', status: 'success' })
      await refreshSubscription()
    } catch (err: any) {
      toast({ title: 'Fejl', description: err?.message, status: 'error' })
    } finally {
      setLoading(false)
    }
  }

  async function startCheckout() {
    if (loadingSettings || amount == null || !offer || (!canPay && !autoRenew)) return
    try {
      setLoading(true)
      const fullName = `${firstName || ''} ${lastName || ''}`.trim()
      if (!firstName || !lastName) {
        throw new Error('Please enter first and last name')
      }
      const url = autoRenew ? '/api/membership/subscription' : '/api/membership/vipps-checkout'
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountDkk: amount, fullName, expectedYears: offer.coversYears,
          expectedRenewalYear: autoRenew ? offer.firstRenewalYear : undefined,
        }),
      })
      const data = await res.json()
      if (res.status === 409) {
        setSettings(await fetchMembershipSettings())
        await refreshSummary()
      }
      if (!res.ok) throw new Error(data?.error || 'Kunne ikke starte betaling')
      window.location.assign(data.url)
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'Checkout failed', status: 'error' })
      setLoading(false)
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
          {offer && !hasSubscription && (!autoRenew || canPay) && (
            <Text color="white" mb={4} aria-live="polite">{offerText(offer)}</Text>
          )}
          <Stack spacing={4} maxW={{ base: '100%', md: '720px' }}>
            {!hasSubscription && (canPay || autoRenew) && (
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                <FormControl>
                  <FormLabel color={'white'}>Fornavn</FormLabel>
                  <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} bg="white" color="black" />
                </FormControl>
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
                  <Text color="white" mb={2}>Afventer godkendelse i MobilePay.</Text>
                )}
                <Button size="sm" variant="outline" color="white" onClick={stopRenewal} isLoading={loading}>Stop abonnement</Button>
              </Box>
            ) : subscriptionOffer && amount != null ? (
              <Stack spacing={2} borderWidth="1px" borderColor="whiteAlpha.400" borderRadius="md" p={3}>
                <Text fontWeight="bold" color="white">Hvis du vælger automatisk fornyelse via MobilePay</Text>
                <Text id="renewal-details" color="white" aria-live="polite" aria-atomic="true">
                  {renewalText(subscriptionOffer, amount)}
                </Text>
                <Checkbox colorScheme="red" color="white" aria-describedby="renewal-details"
                  isChecked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)}>
                  Forny automatisk hvert år
                </Checkbox>
              </Stack>
            ) : null}
            {!hasSubscription && offer && (canPay || autoRenew) && (
              <HStack>
                <Button
                  onClick={startCheckout}
                  isDisabled={loadingSettings || amount == null || (!canPay && !(autoRenew && isActiveClub))}
                  isLoading={loading}
                  colorScheme="red"
                >
                  {autoRenew ? (canPay ? 'Betal og forny automatisk' : 'Start automatisk fornyelse') : 'Betal'}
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



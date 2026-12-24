'use client'

import { resolveMembershipOffer, offerText, renewalText } from '@/app/lib/membershipOffer'
import { useMembershipDate, fetchMembershipSettings, type MembershipSettings } from '@/app/lib/useMembershipDate'
import MembershipSubscription, { fetchSubscription, type SubscriptionView } from '@/components/MembershipSubscription'
import MembershipAmount from '@/components/MembershipAmount'
import React from 'react'
import {
  Box,
  Button,
  Checkbox,
  Container,
  Accordion,
  AccordionButton,
  AccordionIcon,
  AccordionItem,
  AccordionPanel,
  FormControl,
  FormLabel,
  Heading,
  HStack,
  Input,
  Skeleton,
  Spinner,
  Stack,
  Text,
} from '@chakra-ui/react'
import { track } from '@vercel/analytics'
import { signIn } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import StepProgressHeader from '@/components/onboarding/StepProgressHeader'

type OnboardingSessionResponse = { session: { steps?: { discordLinked?: boolean } } | null }
type OnboardingStatusResponse = { membershipAlreadyPaid?: boolean; coveredYears?: number[]; coveredThroughYear?: number | null; zwiftId?: string | null }

export default function JoinPaymentPage() {
  const { push } = useRouter()
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [canPay, setCanPay] = React.useState(false)
  const [settings, setSettings] = React.useState<MembershipSettings | null>(null)
  const [chosenAmount, setAmount] = React.useState<number | null>(null)
  const amount = chosenAmount ?? settings?.defaultAmountDkk ?? null
  const [firstName, setFirstName] = React.useState('')
  const [lastName, setLastName] = React.useState('')
  const today = useMembershipDate(settings?.serverTime)
  const [coverage, setCoverage] = React.useState<OnboardingStatusResponse | null>(null)
  const coveredYears = new Set(coverage?.coveredYears)
  const alreadyPaid = coveredYears.has(Number(today.slice(0, 4)))
  const coveredThroughYear = coverage?.coveredThroughYear
  const [subscription, setSubscription] = React.useState<SubscriptionView>(null)
  const [revision, reload] = React.useReducer((n: number) => n + 1, 0)
  const [autoRenew, setAutoRenew] = React.useState(false)
  const offer = settings && coverage ? resolveMembershipOffer(today, settings.renewalDate, coveredYears, autoRenew ? 'subscription' : 'checkout') : null
  const [message, setMessage] = React.useState<string>('')
  const [messageColor, setMessageColor] = React.useState<string>('orange.300')
  const [isPolling, setIsPolling] = React.useState(false)
  const [giftCode, setGiftCode] = React.useState('')
  const [redeeming, setRedeeming] = React.useState(false)
  const [giftError, setGiftError] = React.useState('')

  function recheck() {
    setMessage('')
    reload()
  }

  // A code from a gift card link (/join?gave=...) is carried through the Discord step.
  React.useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('gave')
    const saved = fromUrl || window.sessionStorage.getItem('dzrGiftCode')
    if (saved) setGiftCode(saved)
  }, [])

  async function redeemGiftCode() {
    if (!giftCode.trim()) return setGiftError('Skriv koden fra gavekortet')
    try {
      setRedeeming(true)
      setGiftError('')
      const res = await fetch('/api/onboarding/gift/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: giftCode }),
      })
      const data = await res.json().catch(() => ({}))
      if (data?.status === 'subscribed' || data?.status === 'settling' || data?.status === 'already_covered') reload()
      if (!res.ok) throw new Error(data?.error || 'Kunne ikke indløse gavekortet')
      window.sessionStorage.removeItem('dzrGiftCode')
      track('onboarding_step2_gift_redeemed')
      await refreshOnboardingStatus()
      push('/join/zwift-id')
    } catch (err: any) {
      setGiftError(err?.message || 'Kunne ikke indløse gavekortet')
      setRedeeming(false)
    }
  }
  async function refreshOnboardingStatus() {
    const res = await fetch('/api/onboarding/status', { cache: 'no-store' })
    if (res.ok) setCoverage(await res.json())
  }
  const rangeText = React.useMemo(() => {
    const min = settings?.minAmountDkk
    const max = settings?.maxAmountDkk
    if (typeof min === 'number' && typeof max === 'number') {
      return `Kontingentet er valgfrit mellem ${min} og ${max} DKK.`
    }
    return ''
  }, [settings])

  // Back from the payment app can restore a frozen page with its button
  // still spinning, without remounting React or providing a return query.
  React.useEffect(() => {
    function resume(event: PageTransitionEvent) {
      if (event.persisted) {
        setSaving(false)
        reload()
      }
    }
    window.addEventListener('pageshow', resume)
    return () => window.removeEventListener('pageshow', resume)
  }, [])

  React.useEffect(() => {
    let ignore = false
    let timer: ReturnType<typeof setTimeout>
    const params = new URLSearchParams(window.location.search)
    const ref = params.get('checkoutReference')
    let checkout = ref && ref !== 'subscription' ? ref : null
    let navigating = false

    function done() {
      navigating = true
      setLoading(true)
      track('onboarding_step2_payment_succeeded')
      push('/join/zwift-id')
    }

    async function check(attempts: number) {
      try {
        if (checkout) {
          const res = await fetch(`/api/onboarding/payment/confirm?reference=${encodeURIComponent(checkout)}`, { cache: 'no-store' })
          const data = await res.json()
          if (ignore) return
          if (res.status >= 500) throw new Error('Checkout unavailable')
          if (res.ok && data.status === 'succeeded') return done()
          if (!res.ok || data.status === 'failed') {
            checkout = null
            setIsPolling(false)
            setMessage(res.ok ? 'Betalingen mislykkedes. Prøv igen.' : 'Denne betaling kunne ikke findes. Tjek din medlemsstatus.')
            setMessageColor('red.300')
          } else {
            setMessage('Bekræfter betaling…')
            setMessageColor('orange.300')
            setIsPolling(true)
            return retry(attempts)
          }
        }

        // Always sync, including a direct visit without a MobilePay redirect.
        const { subscription: sub, completed } = await fetchSubscription('/api/onboarding/subscription')
        if (ignore) return
        if (completed) return done()
        setSubscription(sub)
        if (sub && sub.status !== 'pending' && (attempts === 10 || sub.initialPayment === 'paid')) {
          // A sync or another tab can have granted coverage since page load.
          const res = await fetch('/api/onboarding/status', { cache: 'no-store' })
          if (!res.ok) throw new Error('Coverage unavailable')
          const status: OnboardingStatusResponse = await res.json()
          if (ignore) return
          setCoverage(status)
          if (status.membershipAlreadyPaid) return
        }
        if (sub?.status === 'pending' || (sub?.status === 'active' && sub.initialPayment === 'pending') || sub?.unsettled) {
          retry(attempts)
        }
      } catch {
        if (ignore) return
        if (attempts > 0 && (checkout || attempts < 10)) {
          if (checkout) setIsPolling(true)
          return retry(attempts)
        }
        setLoadError(true)
      } finally {
        if (!ignore && !navigating) setLoading(false)
      }
    }

    function retry(attempts: number) {
      if (attempts > 0) {
        timer = setTimeout(() => check(attempts - 1), 3000)
      } else {
        setMessage('Betalingen er endnu ikke bekræftet. Tjek status igen om lidt.')
        setMessageColor('orange.300')
      }
    }

    async function load() {
      setLoading(true)
      setLoadError(false)
      setIsPolling(false)
      const [settingsData, sessionRes, statusRes] = await Promise.all([
        fetchMembershipSettings(),
        fetch('/api/onboarding/session', { cache: 'no-store' }),
        fetch('/api/onboarding/status', { cache: 'no-store' }),
      ])
      if (!sessionRes.ok) throw new Error('Failed to load onboarding session')
      const session = (await sessionRes.json()) as OnboardingSessionResponse
      const status = statusRes.ok ? await statusRes.json() : null
      if (ignore) return
      const linked = Boolean(session?.session?.steps?.discordLinked)
      setCanPay(linked)
      setSettings(settingsData)
      setCoverage(status)
      if (!linked) return setLoading(false)
      track('onboarding_step_view', { step: 'payment' })
      await check(10)
    }
    load().catch(() => {
      if (ignore) return
      setLoadError(true)
      setLoading(false)
    })
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [push, revision])

  async function startPayment() {
    if (loading || amount == null || !offer?.coversYears.length) return
    try {
      setSaving(true)
      setMessage('')
      const fullName = `${firstName} ${lastName}`.trim()
      if (!fullName) {
        setMessage('Indtast fornavn og efternavn')
        setMessageColor('orange.300')
        setSaving(false)
        return
      }
      track('onboarding_step2_payment_started')
      const res = await fetch('/api/onboarding/payment/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountDkk: amount, fullName, expectedYears: offer.coversYears,
          autoRenew, expectedRenewalYear: autoRenew ? offer.firstRenewalYear : undefined,
        }),
      })
      const data = await res.json()
      if (res.status === 409 && !autoRenew) reload()
      if (!res.ok) throw new Error(data?.error || 'Kunne ikke starte betaling')
      if (!data?.url) throw new Error('Kunne ikke starte betaling')
      window.location.assign(data.url)
    } catch (err: any) {
      if (autoRenew) reload()
      setMessage(err?.message || 'Kunne ikke starte betaling')
      setMessageColor('red.300')
      setSaving(false)
      track('onboarding_step2_payment_failed')
    }
  }

  if (loading) return <Container py={10}><Skeleton height="56px" role="status" aria-label="Henter betaling" /></Container>
  if (loadError && !alreadyPaid) return <Container py={10}><Button onClick={() => window.location.reload()}>Kunne ikke hente betaling. Prøv igen</Button></Container>
  if (!canPay) {
    return (
      <Container maxW="4xl" py={10}>
        <Stack spacing={4}>
          <StepProgressHeader currentStep={2} />
          <Heading color="white">Bliv medlem af DZR - Trin 2 af 3</Heading>
          <Text color="gray.300">Gennemfør trin 1 ved at logge ind med Discord først.</Text>
          <Button as="a" href="/join/discord" colorScheme="red">
            Gå til trin 1
          </Button>
        </Stack>
      </Container>
    )
  }

  return (
    <Container maxW="4xl" py={10}>
      <Stack spacing={6}>
        <StepProgressHeader currentStep={2} />
        <Heading color="white">Bliv medlem af DZR - Trin 2 af 3</Heading>
        <Text color="gray.300">
          Her kan du se din medlemsstatus og betale kontingent for at fortsætte indmeldelsen.
          {rangeText ? ` ${rangeText}` : ''}
        </Text>
        {message ? (
          <HStack spacing={2}>
            {isPolling && <Spinner size="sm" color={messageColor} />}
            <Text color={messageColor}>{message}</Text>
          </HStack>
        ) : null}

        <Box borderWidth="1px" borderColor="gray.700" borderRadius="md" bg="gray.900" p={4}>
          <Stack spacing={1}>
            <Text color="white" fontWeight="bold">Nuværende status</Text>
            {alreadyPaid ? (
              <Text color="green.300">
                Klubmedlem - kontingent betalt
                {typeof coveredThroughYear === 'number' ? ` (dækket til og med ${coveredThroughYear})` : ''}
              </Text>
            ) : (
              <Text color="gray.300">Ikke registreret som betalt klubmedlem endnu</Text>
            )}
          </Stack>
        </Box>

        {alreadyPaid ? (
          <Stack spacing={3}>
            <Button as="a" href="/join/zwift-id" colorScheme="red" onClick={() => track('onboarding_step2_continue_to_step3')}>
              Fortsæt til trin 3
            </Button>
            <Button variant="outline" color="white" borderColor="whiteAlpha.400" onClick={() => signIn('discord', { callbackUrl: '/members-zone' })}>
              Log ind på medlemsområdet
            </Button>
          </Stack>
        ) : isPolling ? (
          <Button onClick={recheck}>Tjek betaling igen</Button>
        ) : subscription && subscription.status !== 'stopped' ? (
          <Stack spacing={3}>
            <MembershipSubscription
              subscription={subscription}
              endpoint="/api/onboarding/subscription"
              onRefresh={() => {
                setAutoRenew(false)
                recheck()
              }}
            />
            <Button onClick={recheck}>Tjek status igen</Button>
          </Stack>
        ) : (
          <>
            {(subscription?.stopRequested || subscription?.unsettled) && (
              <Stack spacing={2}>
                <Text color="white">
                  Vi afventer svar fra MobilePay. Godkend ikke den gamle anmodning. Engangsbetaling og gavekort skal vente, indtil anmodningen er afsluttet.
                  {subscription.stopRequested && !subscription.unsettled && ' Du kan vælge automatisk fornyelse igen for at starte en ny tilmelding.'}
                </Text>
                <Button onClick={recheck}>Tjek status igen</Button>
              </Stack>
            )}
            {!subscription?.stopRequested && !subscription?.unsettled && (
              <Box borderWidth="1px" borderColor="red.700" borderRadius="md" bg="gray.900" p={5}>
                <Stack spacing={3}>
                  <Text color="white" fontWeight="bold">Har du et gavekort?</Text>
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
                    <Button colorScheme="red" onClick={redeemGiftCode} isLoading={redeeming} isDisabled={saving}>Indløs</Button>
                  </HStack>
                  {giftError ? <Text role="alert" color="red.300">{giftError}</Text> : null}
                </Stack>
              </Box>
            )}
            {!subscription?.unsettled && (
              <Box borderWidth="1px" borderColor="gray.700" borderRadius="md" bg="gray.900" p={5}>
                <Stack spacing={4}>
                  {offer && <Text color="white" aria-live="polite">{offerText(offer)}</Text>}
                  {!loading && !coverage && <Button onClick={() => window.location.reload()}>Kunne ikke hente medlemsstatus. Prøv igen</Button>}
                  <FormControl>
                    <FormLabel color="white">Fornavn</FormLabel>
                    <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} bg="white" color="black" />
                  </FormControl>
                  <FormControl>
                    <FormLabel color="white">Efternavn</FormLabel>
                    <Input value={lastName} onChange={(e) => setLastName(e.target.value)} bg="white" color="black" />
                  </FormControl>
                  <MembershipAmount loading={loading} settings={settings} amount={amount} onChange={setAmount} />
                  {offer && amount != null && (
                    <Stack spacing={1} color="gray.300" fontSize="sm">
                      <Checkbox size="sm" isChecked={autoRenew} isDisabled={saving || redeeming}
                        onChange={event => setAutoRenew(event.target.checked)}>
                        Forny automatisk med MobilePay
                      </Checkbox>
                      {autoRenew && (
                        <Text aria-live="polite">
                          {renewalText(offer, amount)} Du kan stoppe aftalen i MobilePay eller på Mine sider.
                        </Text>
                      )}
                    </Stack>
                  )}
                  <Button
                    onClick={startPayment}
                    isLoading={saving}
                    isDisabled={redeeming || (subscription?.stopRequested && !autoRenew) || amount == null || !offer?.coversYears.length}
                    variant="unstyled"
                    h="auto"
                    p={0}
                    _hover={{ opacity: 0.95 }}
                    _active={{ transform: 'translateY(1px)' }}
                    aria-label="Betal med MobilePay"
                  >
                    <Box
                      as="img"
                      src="/general/mobilepay-pay-primary-dk.svg"
                      alt="Betal med MobilePay"
                      w="100%"
                      maxW="340px"
                    />
                  </Button>
                </Stack>
              </Box>
            )}
          </>
        )}

        <Box borderWidth="1px" borderColor="gray.600" borderRadius="md" bg="gray.800">
          <Accordion allowToggle>
            <AccordionItem border="none">
              <h2>
                <AccordionButton _hover={{ bg: 'gray.700' }} py={3}>
                  <Text flex="1" textAlign="left" color="white" fontWeight="bold" fontSize="sm">
                    Vilkår for medlemskab
                  </Text>
                  <AccordionIcon color="white" />
                </AccordionButton>
              </h2>
              <AccordionPanel pb={4} color="gray.300" fontSize="sm" lineHeight="tall">
                <Text mb={2}>Ved betaling af kontingent accepterer du følgende vilkår:</Text>
                <Text mb={1}>• Medlemskabet gælder for den viste periode og refunderes ikke ved opsigelse i perioden.</Text>
                <Text mb={1}>• Medlemskabet udløber ved periodens afslutning, medmindre du vælger automatisk fornyelse. Så trækkes det valgte beløb hver januar, indtil du stopper aftalen.</Text>
                <Text mb={1}>• Betalt kontingent refunderes ikke, jf. foreningens vedtægter §5.</Text>
                <Text>• Som klubmedlem har du stemmeret på generalforsamlinger.</Text>
              </AccordionPanel>
            </AccordionItem>
          </Accordion>
        </Box>
      </Stack>
    </Container>
  )
}

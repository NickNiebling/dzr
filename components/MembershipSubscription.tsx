'use client'

import React from 'react'
import { Box, Button, HStack, Text, useToast } from '@chakra-ui/react'
import type { describeSubscription } from '@/app/lib/membershipSubscription'

export type SubscriptionView = ReturnType<typeof describeSubscription>
type Endpoint = '/api/membership/subscription' | '/api/onboarding/subscription'

export async function fetchSubscription(endpoint: Endpoint): Promise<{ subscription: SubscriptionView; completed: boolean }> {
  const res = await fetch(endpoint, { cache: 'no-store' })
  if (!res.ok) throw new Error('Kunne ikke hente abonnement')
  return res.json()
}

export default function MembershipSubscription({ subscription, endpoint, onRefresh }: {
  subscription: NonNullable<SubscriptionView>
  endpoint: Endpoint
  onRefresh: () => void | Promise<void>
}) {
  const toast = useToast()
  const [stopping, setStopping] = React.useState(false)
  const pending = subscription.status === 'pending'

  async function stop() {
    if (!window.confirm(pending
      ? 'Stop tilmeldingen? Godkend ikke den gamle anmodning i MobilePay. Du kan starte en ny tilmelding med det samme.'
      : 'Stop automatisk fornyelse? Dit nuværende medlemskab gælder stadig perioden ud.')) return
    try {
      setStopping(true)
      const res = await fetch(endpoint, {
        method: 'DELETE',
        headers: { 'X-Subscription-Created-At': subscription.createdAt },
      })
      if (res.status === 409) {
        toast({ title: 'Aftalen er ændret. Tjek den aktuelle status.', status: 'warning' })
        await onRefresh()
        return
      }
      if (!res.ok) throw new Error('Kunne ikke stoppe abonnement')
      toast({ title: pending ? 'Tilmeldingen er stoppet' : 'Automatisk fornyelse er stoppet', status: 'success' })
      await onRefresh()
    } catch {
      toast({ title: 'Kunne ikke stoppe abonnement. Tjek status og prøv igen.', status: 'error' })
    } finally {
      setStopping(false)
    }
  }

  return (
    <Box borderWidth="1px" borderColor={pending ? 'whiteAlpha.500' : 'green.400'} borderRadius="md" p={3}>
      <Text color="white" fontWeight="bold" mb={1}>Automatisk fornyelse</Text>
      <Text color="white" mb={2} aria-live="polite">
        {pending ? (
          <>
            Din tilmelding til automatisk betaling på {subscription.amountDkk} kr. om året afventer godkendelse i MobilePay.
            {!subscription.confirmationUrl && ' Hvis du ikke kan finde anmodningen, kan du stoppe tilmeldingen og starte igen.'}
          </>
        ) : subscription.initialPayment === 'failed' ? (
          'Den første betaling mislykkedes. Stop aftalen, før du prøver igen.'
        ) : subscription.initialPayment === 'pending' ? (
          'Aftalen er godkendt. Vi afventer den første betaling.'
        ) : (
          <>
            Du betaler {subscription.amountDkk} kr. om året.
            {subscription.nextChargeDate && ` Næste træk for medlemsåret ${subscription.nextChargeYear} er i ${new Date(subscription.nextChargeDate).toLocaleDateString('da-DK', { month: 'long', year: 'numeric', timeZone: 'UTC' })}.`}
          </>
        )}
      </Text>
      <HStack wrap="wrap" spacing={3}>
        {pending && subscription.confirmationUrl && !stopping && (
          <Button as="a" href={subscription.confirmationUrl} colorScheme="red" referrerPolicy="no-referrer">
            Fortsæt i MobilePay
          </Button>
        )}
        <Button size="sm" variant="outline" color="white" onClick={stop} isLoading={stopping}>
          {pending ? 'Stop tilmelding' : 'Stop abonnement'}
        </Button>
      </HStack>
    </Box>
  )
}

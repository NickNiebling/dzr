'use client'

import React from 'react'
import { Box, Button, Container, Flex, Icon, Text } from '@chakra-ui/react'
import { GiPresent } from 'react-icons/gi'

// Shown in the Christmas season only. Decided in the browser, so a cached front page does not keep it.
function isGiftSeason(now: Date): boolean {
  const month = now.getMonth()
  return month === 11 || (month === 0 && now.getDate() <= 6)
}

/** Front-page invitation to give a membership as a Christmas present. */
export default function GiftBanner() {
  const [visible, setVisible] = React.useState(false)
  React.useEffect(() => { setVisible(isGiftSeason(new Date())) }, [])
  if (!visible) return null

  return (
    <Container maxW="6xl" py={4}>
      <Box bg="#ad1a2d" borderRadius="lg" px={{ base: 5, md: 8 }} py={5}>
        <Flex direction={{ base: 'column', md: 'row' }} align={{ base: 'start', md: 'center' }} gap={4}>
          <Icon as={GiPresent} boxSize={10} color="white" />
          <Box flex="1">
            <Text color="white" fontWeight="bold" fontSize="lg">Giv et DZR-medlemskab i julegave</Text>
            <Text color="whiteAlpha.900">Betal med MobilePay, og få et gavekort, du kan printe eller sende med det samme.</Text>
          </Box>
          <Button as="a" href="/gave" bg="white" color="#ad1a2d" _hover={{ bg: 'gray.100' }}>Køb gavekort</Button>
        </Flex>
      </Box>
    </Container>
  )
}

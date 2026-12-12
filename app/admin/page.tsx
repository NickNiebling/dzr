'use client'

import AdminShell from '@/components/admin/AdminShell'
import { SimpleGrid, Box, Heading, Text, Button } from '@chakra-ui/react'
import NextLink from 'next/link'

const CARDS = [
  { href: '/admin/membership', title: 'Membership', body: 'Settings, payments, CSV export, role reconcile' },
  { href: '/admin/members', title: 'Members', body: 'Discord members and Zwift ID linking' },
  { href: '/admin/stats', title: 'Stats', body: 'Club growth and Discord activity' },
  { href: '/admin/content', title: 'Content', body: 'Welcome, scheduled, and role messages' },
  { href: '/admin/roles', title: 'Role panels', body: 'selfRoles panels used by the Discord bot' },
  { href: '/admin/signups', title: 'Signup boards', body: 'Live Discord signups, remove riders, board templates' },
  { href: '/admin/knowledge', title: 'Bot knowledge', body: 'Snippets for the Discord AI assistant' },
  { href: '/admin/coach', title: 'DZR Coach', body: 'intervals.icu connections and coaching token usage' },
  { href: '/admin/onboarding', title: 'Onboarding & bot DMs', body: 'Onboarding funnel, bot DM usage, ratings and knowledge gaps' },
  { href: '/admin/outreach', title: 'Member outreach', body: 'DM members from a template' },
  { href: '/admin/ladder', title: 'Ladder', body: 'Check and renew the Ladder session' },
]

export default function AdminHome() {
  return (
    <AdminShell title="Admin">
      <Text color="gray.300" mb={6}>
        Club admin tools on the member site. Each card is a screen that already lives here.
      </Text>
      <SimpleGrid columns={{ base: 1, md: 2, lg: 3 }} spacing={4}>
        {CARDS.map((c) => (
          <Box key={c.href} borderWidth="1px" borderColor="gray.700" rounded="md" p={5}>
            <Heading size="sm" mb={2}>{c.title}</Heading>
            <Text color="gray.400" mb={4} minH="48px">{c.body}</Text>
            <Button as={NextLink} href={c.href} size="sm" colorScheme="red">Open</Button>
          </Box>
        ))}
      </SimpleGrid>
    </AdminShell>
  )
}

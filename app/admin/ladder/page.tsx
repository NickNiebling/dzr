'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  AlertIcon,
  Box,
  Button,
  Code,
  FormControl,
  FormLabel,
  Heading,
  Input,
  Link,
  ListItem,
  OrderedList,
  Stack,
  Text,
} from '@chakra-ui/react'
import AdminShell from '@/components/admin/AdminShell'

type SessionMetadata = {
  updatedAt: string | null
  expiresAt: string | null
  invalidatedAt: string | null
}

function displayTime(value: string | null) {
  return value ? new Date(value).toLocaleString(undefined, { timeZoneName: 'short' }) : '—'
}

export default function LadderAdminPage() {
  const cookie = useRef<HTMLInputElement>(null)
  const [expiresAt, setExpiresAt] = useState('')
  const [metadata, setMetadata] = useState<SessionMetadata | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ status: 'error' | 'success'; message: string } | null>(null)

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch('/api/admin/ladder', { cache: 'no-store' })
        if (!res.ok) throw new Error()
        const result: SessionMetadata = await res.json()
        setMetadata((current) => current ?? result)
      } catch {
        setLoadError(true)
      }
    }
    void load()
  }, [])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !cookie.current) return

    const expiry = new Date(`${expiresAt}Z`)
    if (!(expiry.getTime() > Date.now())) {
      setNotice({ status: 'error', message: 'Enter a future expiry in UTC.' })
      return
    }

    const session = cookie.current.value
    cookie.current.value = ''
    setSaving(true)
    setNotice(null)
    try {
      const res = await fetch('/api/admin/ladder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, expiresAt: expiry.toISOString() }),
      })
      const result = await res.json()
      if (!res.ok) {
        setNotice({ status: 'error', message: result.error || 'Could not save the Ladder session.' })
        return
      }
      setMetadata(result)
      setExpiresAt('')
      setNotice({ status: 'success', message: 'Ladder session validated and saved.' })
    } catch {
      setNotice({ status: 'error', message: 'Could not save the Ladder session. Try again later.' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <AdminShell title="Ladder">
      <Stack maxW="xl" spacing={6}>
        <Box borderWidth="1px" borderColor="gray.700" rounded="md" p={5}>
          <Heading size="sm" mb={3}>Current session</Heading>
          {metadata ? (
            <>
              <Stack as="dl" spacing={3}>
                <Box>
                  <Text as="dt" color="gray.400">Last updated</Text>
                  <Text as="dd">{displayTime(metadata.updatedAt)}</Text>
                </Box>
                <Box>
                  <Text as="dt" color="gray.400">Expected expiry</Text>
                  <Text as="dd">{displayTime(metadata.expiresAt)}</Text>
                </Box>
              </Stack>
              {metadata.invalidatedAt && (
                <Text color="orange.300" mt={3}>Ladder rejected this session on {displayTime(metadata.invalidatedAt)}.</Text>
              )}
            </>
          ) : (
            <Text role="status" color="gray.400">
              {loadError ? 'Could not load the current session.' : 'Loading session details…'}
            </Text>
          )}
        </Box>

        <Box>
          <Heading size="sm" mb={3}>Find your Ladder session</Heading>
          <OrderedList spacing={2} color="gray.300">
            <ListItem>
              Sign in to <Link href="https://ladder.cycleracing.club" color="red.300" isExternal>Ladder</Link> with the club account.
            </ListItem>
            <ListItem>In browser DevTools, open Application (Chrome or Edge) or Storage (Firefox).</ListItem>
            <ListItem>Under Cookies, select the Ladder site. Copy the <Code>connect.sid</Code> value and check its expiry.</ListItem>
          </OrderedList>
        </Box>

        <Stack as="form" method="post" onSubmit={save} spacing={4}>
          <FormControl isRequired>
            <FormLabel>New connect.sid</FormLabel>
            <Input ref={cookie} type="password" autoComplete="new-password" isDisabled={saving} />
          </FormControl>
          <FormControl isRequired>
            <FormLabel>Expected expiry (UTC)</FormLabel>
            <Input
              type="datetime-local"
              step={1}
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
              isDisabled={saving}
              sx={{ colorScheme: 'dark' }}
            />
          </FormControl>
          {notice && (
            <Alert status={notice.status} variant="left-accent" color="gray.900">
              <AlertIcon />
              {notice.message}
            </Alert>
          )}
          <Button type="submit" colorScheme="red" alignSelf="start" isLoading={saving}>
            Validate &amp; Save
          </Button>
        </Stack>
      </Stack>
    </AdminShell>
  )
}

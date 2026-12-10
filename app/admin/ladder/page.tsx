'use client'

import { useEffect, useRef, useState, type SubmitEvent } from 'react'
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
  Stack,
  Text,
} from '@chakra-ui/react'
import AdminShell from '@/components/admin/AdminShell'

type SessionMetadata = {
  updatedAt: string | null
  expiresAt: string | null
  invalidatedAt: string | null
}
type Notice = { status: 'error' | 'success'; message: string }

function displayTime(value: string | null) {
  return value ? new Date(value).toLocaleString(undefined, { timeZoneName: 'short' }) : '—'
}

export default function LadderAdminPage() {
  const cookie = useRef<HTMLInputElement>(null)
  const [metadata, setMetadata] = useState<SessionMetadata | null>()
  const [notice, setNotice] = useState<Notice | 'saving'>()
  const saving = notice === 'saving'

  useEffect(() => {
    fetch('/api/admin/ladder', { cache: 'no-store' })
      .then((res) => res.ok ? res.json() : null)
      .catch(() => null)
      .then((result: SessionMetadata | null) => setMetadata((current) => current ?? result))
  }, [])

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !cookie.current) return

    const form = event.currentTarget
    const expiry = new Date(`${new FormData(form).get('expiresAt')}Z`)
    if (!(expiry.getTime() > Date.now())) {
      setNotice({ status: 'error', message: 'Enter a future expiry in UTC.' })
      return
    }

    const session = cookie.current.value
    cookie.current.value = ''
    setNotice('saving')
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
      form.reset()
      setNotice({ status: 'success', message: 'Ladder session validated and saved.' })
    } catch {
      setNotice({ status: 'error', message: 'Could not save the Ladder session. Try again later.' })
    }
  }

  return (
    <AdminShell title="Ladder">
      <Stack maxW="xl" spacing={6}>
        <Box borderWidth="1px" borderColor="gray.700" rounded="md" p={5}>
          <Heading size="sm" mb={3}>Current session</Heading>
          {metadata ? (
            <Stack spacing={2}>
              <Text>Last updated {displayTime(metadata.updatedAt)}</Text>
              <Text>Expected expiry {displayTime(metadata.expiresAt)}</Text>
              {metadata.invalidatedAt && (
                <Text color="orange.300">Ladder rejected this session on {displayTime(metadata.invalidatedAt)}.</Text>
              )}
            </Stack>
          ) : (
            <Text role="status" color="gray.400">
              {metadata === null ? 'Could not load the current session.' : 'Loading session details…'}
            </Text>
          )}
        </Box>

        <Box>
          <Heading size="sm" mb={3}>Find your Ladder session</Heading>
          <Text color="gray.300">
            Sign in to <Link href="https://ladder.cycleracing.club" color="red.300" isExternal>Ladder</Link> with the club account.
            In DevTools, open Application (Chrome or Edge) or Storage (Firefox), then select the Ladder site under Cookies.
            Copy the <Code>connect.sid</Code> value and check its expiry.
          </Text>
        </Box>

        <form method="post" onSubmit={save}>
          <Stack spacing={4}>
            <FormControl isRequired isDisabled={saving}>
              <FormLabel>New connect.sid</FormLabel>
              <Input ref={cookie} type="password" autoComplete="new-password" />
            </FormControl>
            <FormControl isRequired isDisabled={saving}>
              <FormLabel>Expected expiry (UTC)</FormLabel>
              <Input name="expiresAt" type="datetime-local" step={1} sx={{ colorScheme: 'dark' }} />
            </FormControl>
            {notice && notice !== 'saving' && (
              <Alert status={notice.status} variant="left-accent" color="gray.900">
                <AlertIcon />
                {notice.message}
              </Alert>
            )}
            <Button type="submit" colorScheme="red" alignSelf="start" isLoading={saving}>
              Validate &amp; Save
            </Button>
          </Stack>
        </form>
      </Stack>
    </AdminShell>
  )
}

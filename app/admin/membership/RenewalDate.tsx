import { Box, HStack, Select, Text } from '@chakra-ui/react'
import { daysInMonth, resolveMembershipOffer } from '@/app/lib/membershipOffer'

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const twoDigits = (n: number) => String(n).padStart(2, '0')

export default function RenewalDate({ value, today, onChange }: {
  value: string
  today: string
  onChange: (date: string) => void
}) {
  const [month, day] = value.split('-').map(Number)
  const signup = resolveMembershipOffer(today, value, new Set())
  const renewal = resolveMembershipOffer(today, value, new Set([signup.year]))
  const nextChange = signup.renewalOpen ? `${signup.year + 1}-01-01` : `${signup.year}-${value}`

  return (
    <Box mb={4}>
      <Text fontSize="sm" mb={1}>Annual renewal date (Copenhagen time)</Text>
      <HStack mb={2}>
        <Select aria-label="Renewal day" w="5rem" bg="gray.900" value={day}
          onChange={e => onChange(`${twoDigits(month)}-${twoDigits(Number(e.target.value))}`)}>
          {Array.from({ length: daysInMonth(month) }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </Select>
        <Select aria-label="Renewal month" w="11rem" bg="gray.900" value={month}
          onChange={e => {
            const m = Number(e.target.value)
            onChange(`${twoDigits(m)}-${twoDigits(Math.min(day, daysInMonth(m)))}`)
          }}>
          {months.map((label, i) => <option key={label} value={i + 1}>{label}</option>)}
        </Select>
      </HStack>
      <Text fontSize="sm">From this date, one payment includes next year. Automatic charges still fall on 1 January.</Text>
      <Box bg="whiteAlpha.100" rounded="md" p={3} mt={3} fontSize="sm" aria-live="polite">
        <Text fontWeight="bold">Preview for {today}</Text>
        <Text>New members get {signup.coversYears.join(' and ')}.</Text>
        <Text>Members covered for {signup.year} {renewal.coversYears.length
          ? `can renew for ${renewal.coversYears[0]}.`
          : `can renew from ${renewal.nextRenewalDate}.`}</Text>
        <Text color="gray.300">Next change on {nextChange}.</Text>
      </Box>
    </Box>
  )
}

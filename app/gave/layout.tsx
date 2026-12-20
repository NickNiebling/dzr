import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Giv et DZR-medlemskab i gave',
  description:
    'Giv et klubmedlemskab af Danish Zwift Racers i julegave. Betal med MobilePay og få et gavekort med en kode, du kan printe eller sende videre.',
  alternates: { canonical: '/gave' },
  openGraph: {
    title: 'Giv et DZR-medlemskab i gave',
    description: 'Et år i Danish Zwift Racers: DCU E-Serien, ZRL, Club Ladder og et stærkt fællesskab.',
    url: '/gave',
    locale: 'da_DK',
    type: 'website',
  },
}

export default function GiftLayout({ children }: { children: React.ReactNode }) {
  return children
}

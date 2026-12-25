// app/providers.tsx
'use client'

import { ChakraProvider, extendTheme, theme as chakraTheme, type StyleFunctionProps } from '@chakra-ui/react';
import { useSyncExternalStore } from 'react';
import { SessionProvider } from 'next-auth/react';

// AdminShell always has a dark background, regardless of the site color mode.
const adminButton = (variant: 'outline' | 'ghost' | 'solid') => (props: StyleFunctionProps) => ({
  '[data-admin] &': {
    ...chakraTheme.components.Button.variants![variant]({ ...props, colorMode: 'dark' }),
    ...(variant === 'outline' && { borderColor: 'currentColor' }),
    _disabled: { opacity: 0.75 },
  },
})

const theme = extendTheme({
  components: { Button: { variants: {
    outline: adminButton('outline'),
    ghost: adminButton('ghost'),
    solid: adminButton('solid'),
  } } },
  fonts: {
    body: 'Roboto, sans-serif, bold 900',
    heading: 'Roboto, sans-serif, black 900',
    // Add more font styles if needed
  },
  styles: {
    global: {
      body: {
        background: 'black',
      },
      'select option, option': {
        color: '#171923',
        backgroundColor: '#fff',
      },
    },
  },
});

function subscribeToConnectivity(notify: () => void) {
  window.addEventListener('online', notify)
  window.addEventListener('offline', notify)
  return () => {
    window.removeEventListener('online', notify)
    window.removeEventListener('offline', notify)
  }
}

export function Providers({ children }: { children: React.ReactNode }) {
  // NextAuth v4 only applies refetchWhenOffline to polling. A failed
  // visibility refetch can replace the current session with null.
  const online = useSyncExternalStore(subscribeToConnectivity, () => navigator.onLine !== false, () => true)
  return (
    <SessionProvider refetchWhenOffline={false} refetchOnWindowFocus={online}>
      <ChakraProvider theme={theme}>{children}</ChakraProvider>
    </SessionProvider>
  )
}

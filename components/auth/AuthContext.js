// components/auth/AuthContext.js

'use client';

import { reportRecurringError } from '@/apps/bot/services/recurringError';
import React, { createContext, useState, useEffect } from 'react';
import {
  onAuthStateChanged,
  signInWithCustomToken,
} from 'firebase/auth';
import { auth } from '@/app/utils/firebaseConfig';
import { useSession } from 'next-auth/react';

export const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [currentUser, setCurrentUser] = useState(null);
  const [signInFailed, setSignInFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const { data: session } = useSession();

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
      setLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // Bridge NextAuth session -> Firebase custom token sign-in
  useEffect(() => {
    async function bridgeSessionToFirebase() {
      try {
        if (auth.currentUser) return;
        if (session?.user) {
          setSignInFailed(false);
          const resp = await fetch('/api/auth/firebase-token');
          // Session expiry is normal. The token route reports server failures once.
          if (!resp.ok) {
            setSignInFailed(true);
            return;
          }
          const { customToken } = await resp.json();
          if (customToken) {
            await signInWithCustomToken(auth, customToken);
          } else {
            setSignInFailed(true);
            reportRecurringError('firebase.missingToken', 'Firebase token missing from successful response');
          }
        }
      } catch (err) {
        setSignInFailed(true);
        // Navigation and offline clients can interrupt login. Skip these transient failures.
        if (err?.name === 'AbortError' || err?.code === 'auth/network-request-failed' ||
            (err instanceof TypeError && !navigator.onLine)) return;
        const code = /^auth\/[a-z-]+$/.test(err?.code) ? err.code : 'unknown';
        reportRecurringError('firebase.signIn', `Firebase session sign-in failed (${code})`);
      }
    }
    bridgeSessionToFirebase();
  }, [session]);

  return (
    <AuthContext.Provider value={{ currentUser, loading, signInFailed }}>
      {children}
    </AuthContext.Provider>
  );
};

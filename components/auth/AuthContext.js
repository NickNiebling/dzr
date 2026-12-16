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
        // Every browser has its own reporting window. Only report SDK configuration
        // failures here. Network interruptions and expired sessions are expected.
        if (['auth/invalid-custom-token', 'auth/custom-token-mismatch', 'auth/invalid-api-key'].includes(err?.code)) {
          reportRecurringError('firebase.signIn', `Firebase session sign-in failed (${err.code})`);
        }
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

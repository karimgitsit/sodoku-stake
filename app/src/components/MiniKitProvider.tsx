'use client';

import { ReactNode, useCallback, useEffect, useState, createContext, useContext } from 'react';
import { MiniKit } from '@worldcoin/minikit-js';
import { checkExistingSession, ensureSignedIn, isMiniKitAvailable, type SignedInUser } from '@/lib/worldcoin';

interface MiniKitProviderProps {
  children: ReactNode;
}

interface WalletContextType {
  user: SignedInUser | null;
  username: string | null;
  signIn: () => Promise<SignedInUser>;
  signInError: string | null;
}

const WalletContext = createContext<WalletContextType>({
  user: null,
  username: null,
  signIn: ensureSignedIn,
  signInError: null,
});

export function useWallet() {
  return useContext(WalletContext);
}

export function MiniKitProvider({ children }: MiniKitProviderProps) {
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [worldAppUsername, setWorldAppUsername] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);

  const signIn = useCallback(
    () =>
      ensureSignedIn().then(
        (signedInUser) => {
          setUser((current) => (current?.id === signedInUser.id ? current : signedInUser));
          setSignInError(null);
          return signedInUser;
        },
        (error: Error) => {
          setSignInError(error.message);
          throw error;
        }
      ),
    []
  );

  // Silently restore an existing session cookie on launch without popping up walletAuth unprompted.
  useEffect(() => {
    let cancelled = false;
    checkExistingSession().then((existingUser) => {
      if (!cancelled && existingUser) {
        setUser((current) => (current?.id === existingUser.id ? current : existingUser));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // MiniKit.walletAuth does not return the username, so it needs its own lookup.
  const walletAddress = user?.walletAddress;
  useEffect(() => {
    if (!walletAddress || !isMiniKitAvailable()) return;
    MiniKit.getUserByAddress(walletAddress)
      .then((profile) => setWorldAppUsername(profile.username ?? null))
      .catch((error) => console.warn('[MiniKit] Username lookup failed:', error));
  }, [walletAddress]);

  const username = worldAppUsername || user?.username || null;

  return (
    <WalletContext.Provider value={{ user, username, signIn, signInError }}>
      {children}
    </WalletContext.Provider>
  );
}

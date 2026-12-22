import type { Session } from '@supabase/supabase-js';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useDatabase } from '@/db/DatabaseContext';
import { getSupabaseClient, isSupabaseConfigured } from '@/platform/supabaseClient';
import {
  clearLocalAuthSession,
  fetchHouseholdMembership,
  getCachedAuthUserId,
  isNetworkAuthError,
  loadCachedMembership,
  syncHouseholdMembershipLocally,
  translateAuthError,
  type HouseholdMembership,
} from './authService';

export type AuthStatus =
  | 'loading'
  | 'unconfigured'
  | 'unauthenticated'
  | 'no_household'
  | 'authenticated';

export interface AuthContextValue {
  status: AuthStatus;
  membership: HouseholdMembership | null;
  isOfflineFallback: boolean;
  userEmail: string | null;
  membershipError: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  retryMembership: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { db, writeQueue, migrationResult } = useDatabase();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [membership, setMembership] = useState<HouseholdMembership | null>(null);
  const [isOfflineFallback, setIsOfflineFallback] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [membershipError, setMembershipError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeResolutionIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resolveMembershipForSession = useCallback(
    async (session: Session | null): Promise<void> => {
      const resolutionId = activeResolutionIdRef.current + 1;
      activeResolutionIdRef.current = resolutionId;

      const client = getSupabaseClient();
      if (!client) {
        if (mountedRef.current && activeResolutionIdRef.current === resolutionId) {
          setMembership(null);
          setIsOfflineFallback(false);
          setUserEmail(null);
          setMembershipError(null);
          setStatus('unconfigured');
        }
        return;
      }

      if (!session?.user) {
        if (mountedRef.current && activeResolutionIdRef.current === resolutionId) {
          setMembership(null);
          setIsOfflineFallback(false);
          setUserEmail(null);
          setMembershipError(null);
          setStatus('unauthenticated');
        }
        return;
      }

      const currentUserId = session.user.id;
      const currentEmail = session.user.email ?? null;
      if (mountedRef.current && activeResolutionIdRef.current === resolutionId) {
        setUserEmail(currentEmail);
      }

      try {
        const remoteMembership = await fetchHouseholdMembership(
          client,
          currentUserId,
          currentEmail,
        );
        if (!mountedRef.current || activeResolutionIdRef.current !== resolutionId) {
          return;
        }

        if (!remoteMembership) {
          setMembership(null);
          setIsOfflineFallback(false);
          setMembershipError(null);
          setStatus('no_household');
          return;
        }

        await syncHouseholdMembershipLocally(db, writeQueue, remoteMembership);
        if (!mountedRef.current || activeResolutionIdRef.current !== resolutionId) {
          return;
        }

        setMembership(remoteMembership);
        setIsOfflineFallback(false);
        setMembershipError(null);
        setStatus('authenticated');
      } catch (err) {
        const cached = await loadCachedMembership(db, currentUserId);
        if (!mountedRef.current || activeResolutionIdRef.current !== resolutionId) {
          return;
        }

        if (cached) {
          setMembership(cached);
          setIsOfflineFallback(true);
          setMembershipError(null);
          setStatus('authenticated');
          return;
        }

        setMembership(null);
        setIsOfflineFallback(false);
        setMembershipError(
          isNetworkAuthError(err)
            ? translateAuthError(err)
            : 'Não foi possível carregar os dados da família agora. Tente novamente.',
        );
        setStatus('no_household');
      }
    },
    [db, writeQueue],
  );

  useEffect(() => {
    if (migrationResult.status !== 'ready') {
      return;
    }

    if (!isSupabaseConfigured()) {
      setMembership(null);
      setIsOfflineFallback(false);
      setUserEmail(null);
      setMembershipError(null);
      setStatus('unconfigured');
      return;
    }

    const client = getSupabaseClient();
    if (!client) {
      setStatus('unconfigured');
      return;
    }

    let cancelled = false;

    const bootstrapSession = async () => {
      try {
        const { data, error } = await client.auth.getSession();
        if (cancelled) return;

        if (data.session?.user) {
          await resolveMembershipForSession(data.session);
          return;
        }

        if (error && isNetworkAuthError(error)) {
          const cachedUserId = await getCachedAuthUserId(db);
          if (cachedUserId) {
            const cached = await loadCachedMembership(db, cachedUserId);
            if (!cancelled && cached) {
              setUserEmail(cached.email);
              setMembership(cached);
              setIsOfflineFallback(true);
              setMembershipError(null);
              setStatus('authenticated');
              return;
            }
          }
        }

        await resolveMembershipForSession(null);
      } catch (err) {
        if (cancelled) return;
        if (isNetworkAuthError(err)) {
          const cachedUserId = await getCachedAuthUserId(db);
          if (cachedUserId) {
            const cached = await loadCachedMembership(db, cachedUserId);
            if (!cancelled && cached) {
              setUserEmail(cached.email);
              setMembership(cached);
              setIsOfflineFallback(true);
              setMembershipError(null);
              setStatus('authenticated');
              return;
            }
          }
        }
        await resolveMembershipForSession(null);
      }
    };

    void bootstrapSession();

    const { data: subscription } = client.auth.onAuthStateChange((event, nextSession) => {
      if (cancelled || event === 'INITIAL_SESSION') {
        return;
      }
      setTimeout(() => {
        if (!cancelled) {
          void resolveMembershipForSession(nextSession);
        }
      }, 0);
    });

    return () => {
      cancelled = true;
      subscription.subscription.unsubscribe();
    };
  }, [db, migrationResult.status, resolveMembershipForSession]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<void> => {
      const trimmedEmail = email.trim();
      if (!trimmedEmail || !password) {
        throw new Error('Informe seu e-mail e sua senha para entrar.');
      }

      const client = getSupabaseClient();
      if (!client) {
        throw new Error('As credenciais do Supabase não estão configuradas neste aplicativo.');
      }

      try {
        const { data, error } = await client.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (error) {
          throw new Error(translateAuthError(error));
        }
        if (!data.session?.user) {
          throw new Error('Não foi possível iniciar a sessão agora. Tente novamente.');
        }
        await resolveMembershipForSession(data.session);
      } catch (err) {
        if (
          err instanceof Error &&
          (err.message === 'E-mail ou senha incorretos.' ||
            err.message.startsWith('Sem conexão') ||
            err.message.startsWith('Este e-mail') ||
            err.message.startsWith('Muitas tentativas') ||
            err.message.startsWith('Informe ') ||
            err.message.startsWith('Não foi possível'))
        ) {
          throw err;
        }
        throw new Error(translateAuthError(err));
      }
    },
    [resolveMembershipForSession],
  );

  const signOut = useCallback(async (): Promise<void> => {
    activeResolutionIdRef.current += 1;
    const client = getSupabaseClient();
    if (client) {
      await client.auth
        .signOut()
        .catch(() => client.auth.signOut({ scope: 'local' }))
        .catch(() => undefined);
    }
    await clearLocalAuthSession(db, writeQueue);
    if (mountedRef.current) {
      setMembership(null);
      setIsOfflineFallback(false);
      setUserEmail(null);
      setMembershipError(null);
      setStatus('unauthenticated');
    }
  }, [db, writeQueue]);

  const retryMembership = useCallback(async (): Promise<void> => {
    const client = getSupabaseClient();
    if (!client) {
      setStatus('unconfigured');
      return;
    }
    setStatus('loading');
    setMembershipError(null);
    try {
      const { data } = await client.auth.getSession();
      await resolveMembershipForSession(data.session);
    } catch (err) {
      if (mountedRef.current) {
        setMembershipError(translateAuthError(err));
        setStatus('no_household');
      }
    }
  }, [resolveMembershipForSession]);

  return (
    <AuthContext.Provider
      value={{
        status,
        membership,
        isOfflineFallback,
        userEmail,
        membershipError,
        signIn,
        signOut,
        retryMembership,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

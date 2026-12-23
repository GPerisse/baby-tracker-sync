import type { RealtimeChannel } from '@supabase/supabase-js';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import { useDatabase } from '@/db/DatabaseContext';
import { useAuth } from '@/features/auth/AuthContext';
import { isNetworkAuthError } from '@/features/auth/authService';
import { getSupabaseClient } from '@/platform/supabaseClient';
import { countUnattemptedOutbox, getFirstFailedOutbox } from './outboxRepository';
import type { SyncLifecycleState } from './syncFormatters';
import { getDefaultSupabaseSyncGateway, SyncTimeoutError } from './supabaseSyncGateway';
import {
  getSyncStatusSummary,
  resolveEventConflict,
  runFullSync,
} from './syncService';

export interface SyncContextValue {
  state: SyncLifecycleState;
  pendingCount: number;
  openConflictCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
  initialSyncCompleted: boolean;
  syncNow: () => Promise<void>;
  resolveConflict: (
    conflictId: string,
    choice: 'keep_local' | 'keep_remote',
  ) => Promise<void>;
}

const REALTIME_TABLES = [
  'events',
  'nursing_segments',
  'volume_entries',
  'diaper_entries',
  'children',
  'caregivers',
  'child_preferences',
] as const;

const LOCAL_WRITE_DEBOUNCE_MS = 500;
const REALTIME_DEBOUNCE_MS = 300;
const REALTIME_FALLBACK_POLL_MS = 10_000;
const RECOVERY_INTERVAL_MS = 15_000;

function isOfflineSyncMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  if (isNetworkAuthError(message)) return true;
  const lower = message.toLowerCase();
  return lower.includes('sem conexão') || lower.includes('demorou demais');
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { db, writeQueue, migrationResult, dataVersion } = useDatabase();
  const auth = useAuth();

  const [state, setState] = useState<SyncLifecycleState>('idle');
  const [pendingCount, setPendingCount] = useState(0);
  const [openConflictCount, setOpenConflictCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [initialSyncCompleted, setInitialSyncCompleted] = useState(false);
  const [isRealtimeSubscribed, setIsRealtimeSubscribed] = useState(false);
  const [realtimeReconnectNonce, setRealtimeReconnectNonce] = useState(0);

  const mountedRef = useRef(true);
  const isSyncingRef = useRef(false);
  const isRealtimeSubscribedRef = useRef(false);
  const queuedRealtimePullRef = useRef(false);
  const stateRef = useRef<SyncLifecycleState>('idle');
  const appStateRef = useRef<string>(AppState.currentState ?? 'active');
  const localWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const realtimeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSyncFinishedVersionRef = useRef(0);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const isSyncActive =
    migrationResult.status === 'ready' &&
    auth.status === 'authenticated' &&
    auth.membership !== null;

  const activeHouseholdId = isSyncActive ? auth.membership?.householdId ?? null : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (localWriteTimerRef.current) {
        clearTimeout(localWriteTimerRef.current);
        localWriteTimerRef.current = null;
      }
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
    };
  }, []);

  const refreshSummary = useCallback(async () => {
    if (migrationResult.status !== 'ready') {
      return { pendingCount: 0, openConflictCount: 0, lastSyncAt: null };
    }
    const [summary, failedEntry] = await Promise.all([
      getSyncStatusSummary(db),
      getFirstFailedOutbox(db),
    ]);
    if (mountedRef.current) {
      setPendingCount(summary.pendingCount);
      setOpenConflictCount(summary.openConflictCount);
      setLastSyncAt(summary.lastSyncAt);
      if (failedEntry?.last_error) {
        setLastError((prev) => prev ?? failedEntry.last_error);
      } else if (summary.pendingCount === 0 && stateRef.current === 'idle') {
        setLastError(null);
      }
    }
    return summary;
  }, [db, migrationResult.status]);

  const executeSync = useCallback(async (): Promise<void> => {
    if (!activeHouseholdId || migrationResult.status !== 'ready') {
      return;
    }

    if (isSyncingRef.current) {
      return;
    }

    if (localWriteTimerRef.current) {
      clearTimeout(localWriteTimerRef.current);
      localWriteTimerRef.current = null;
    }

    const gateway = getDefaultSupabaseSyncGateway();
    if (!gateway) {
      try {
        await refreshSummary();
      } catch (err) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Sync]', 'Falha ao atualizar resumo local:', err);
        }
      }
      if (mountedRef.current) {
        setState('offline');
        setInitialSyncCompleted(true);
      }
      return;
    }

    isSyncingRef.current = true;
    queuedRealtimePullRef.current = false;
    let nextState: SyncLifecycleState = 'error';
    let nextError: string | null = null;
    let shouldScheduleFollowUp = false;

    if (mountedRef.current) {
      setState('syncing');
    }

    try {
      const result = await runFullSync(db, writeQueue, gateway, activeHouseholdId);
      const failedEntry = await getFirstFailedOutbox(db);

      if (mountedRef.current) {
        setPendingCount(result.pendingCount);
        setOpenConflictCount(result.conflictCount);
        setLastSyncAt(result.lastSyncAt);
      }

      if (result.abortedByError || failedEntry) {
        const resolvedError = result.lastError ?? failedEntry?.last_error ?? null;
        const isOffline = result.abortedByError
          ? Boolean(result.isNetworkError)
          : isOfflineSyncMessage(resolvedError);
        nextState = isOffline ? 'offline' : 'error';
        nextError =
          resolvedError ??
          (isOffline
            ? 'Sem conexão com a internet. Tentaremos novamente automaticamente.'
            : 'Não foi possível sincronizar agora. Tente novamente em instantes.');
      } else {
        nextState = 'idle';
        nextError = null;
        const hadQueuedRealtime = queuedRealtimePullRef.current;
        queuedRealtimePullRef.current = false;
        const unattempted = await countUnattemptedOutbox(db);
        if (hadQueuedRealtime || unattempted > 0) {
          shouldScheduleFollowUp = true;
        }
      }
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[Sync]', 'Erro durante executeSync:', err);
      }
      try {
        await refreshSummary();
      } catch (summaryErr) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Sync]', 'Falha ao atualizar resumo após erro:', summaryErr);
        }
      }
      if (isNetworkAuthError(err)) {
        nextState = 'offline';
        nextError =
          err instanceof SyncTimeoutError
            ? 'A sincronização demorou demais para responder. Verifique sua conexão e tente novamente.'
            : 'Sem conexão com a internet. Os dados estão salvos neste celular.';
      } else {
        nextState = 'error';
        nextError =
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : 'Não foi possível sincronizar agora. Tente novamente em instantes.';
      }
    } finally {
      lastSyncFinishedVersionRef.current = writeQueue.getVersion();
      isSyncingRef.current = false;
      if (mountedRef.current) {
        setState(nextState);
        setLastError(nextError);
        setInitialSyncCompleted(true);
        if (shouldScheduleFollowUp && !localWriteTimerRef.current) {
          localWriteTimerRef.current = setTimeout(() => {
            localWriteTimerRef.current = null;
            if (mountedRef.current && !isSyncingRef.current) {
              void executeSync();
            }
          }, LOCAL_WRITE_DEBOUNCE_MS);
        }
      }
    }
  }, [activeHouseholdId, db, migrationResult.status, refreshSummary, writeQueue]);

  // Reset state and timers whenever authentication ends or household changes.
  useEffect(() => {
    if (!isSyncActive || !activeHouseholdId) {
      if (localWriteTimerRef.current) {
        clearTimeout(localWriteTimerRef.current);
        localWriteTimerRef.current = null;
      }
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
      setInitialSyncCompleted(false);
      setState('idle');
      setLastError(null);
      return;
    }

    setInitialSyncCompleted(false);
    if (auth.isOfflineFallback) {
      setState('offline');
    }

    void (async () => {
      try {
        await refreshSummary();
        await executeSync();
      } catch (err) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Sync]', 'Falha na sincronização inicial:', err);
        }
      }
    })();
  }, [activeHouseholdId, auth.isOfflineFallback, executeSync, isSyncActive, refreshSummary]);

  useEffect(() => {
    if (!isSyncActive || !activeHouseholdId) {
      return;
    }

    let cancelled = false;
    const isFromSyncWrite = dataVersion <= lastSyncFinishedVersionRef.current;

    void (async () => {
      try {
        const [summary, unattemptedCount] = await Promise.all([
          refreshSummary(),
          countUnattemptedOutbox(db),
        ]);
        if (cancelled) return;

        if (
          !isFromSyncWrite &&
          summary.pendingCount > 0 &&
          unattemptedCount > 0 &&
          !isSyncingRef.current
        ) {
          if (localWriteTimerRef.current) {
            clearTimeout(localWriteTimerRef.current);
          }
          localWriteTimerRef.current = setTimeout(() => {
            localWriteTimerRef.current = null;
            if (!cancelled && !isSyncingRef.current) {
              void executeSync();
            }
          }, LOCAL_WRITE_DEBOUNCE_MS);
        }
      } catch (err) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Sync]', 'Falha ao observar escrita local:', err);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeHouseholdId, dataVersion, db, executeSync, isSyncActive, refreshSummary]);

  useEffect(() => {
    if (!isSyncActive || !activeHouseholdId) {
      isRealtimeSubscribedRef.current = false;
      setIsRealtimeSubscribed(false);
      return;
    }

    const client = getSupabaseClient();
    if (!client) {
      isRealtimeSubscribedRef.current = false;
      setIsRealtimeSubscribed(false);
      return;
    }

    let active = true;
    let channel: RealtimeChannel | null = null;
    isRealtimeSubscribedRef.current = false;
    setIsRealtimeSubscribed(false);

    const filterExpr = `household_id=eq.${activeHouseholdId}`;

    const scheduleRealtimePull = (payload: { table?: string; eventType?: string }) => {
      if (!active) return;
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.log('[Realtime] evento:', payload.table, payload.eventType);
      }
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
      }
      realtimeTimerRef.current = setTimeout(() => {
        realtimeTimerRef.current = null;
        if (!active) return;
        if (isSyncingRef.current) {
          queuedRealtimePullRef.current = true;
          return;
        }
        void executeSync();
      }, REALTIME_DEBOUNCE_MS);
    };

    const { data: authSubscription } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      const nextAccessToken = nextSession?.access_token;
      if (!nextAccessToken) return;
      void Promise.resolve(client.realtime.setAuth(nextAccessToken)).catch((authErr: unknown) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(
            '[Realtime] erro:',
            authErr instanceof Error ? authErr.message : 'Falha ao atualizar sessão Realtime',
          );
        }
      });
    });

    const connectRealtimeChannel = async () => {
      try {
        const { data, error } = await client.auth.getSession();
        if (error && typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Realtime] erro:', error.message);
        }
        const accessToken = data.session?.access_token;
        if (accessToken) {
          await client.realtime.setAuth(accessToken);
        }
      } catch (err) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(
            '[Realtime] erro:',
            err instanceof Error ? err.message : 'Falha ao autenticar canal Realtime',
          );
        }
      }

      if (!active || !mountedRef.current) return;

      const nextChannel: RealtimeChannel = client.channel(`household-sync:${activeHouseholdId}`);
      channel = nextChannel;

      for (const table of REALTIME_TABLES) {
        nextChannel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table,
            filter: filterExpr,
          },
          (payload) => {
            scheduleRealtimePull(payload);
          },
        );
      }

      nextChannel.subscribe((status, err) => {
        if (!active || !mountedRef.current) return;
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.log('[Realtime] status:', status);
          if (err) {
            console.warn('[Realtime] erro:', err.message);
          }
        }
        const subscribed = status === 'SUBSCRIBED';
        isRealtimeSubscribedRef.current = subscribed;
        setIsRealtimeSubscribed(subscribed);

        if (subscribed && (stateRef.current === 'offline' || stateRef.current === 'error')) {
          void executeSync();
        }
      });
    };

    void connectRealtimeChannel();

    return () => {
      active = false;
      isRealtimeSubscribedRef.current = false;
      setIsRealtimeSubscribed(false);
      authSubscription.subscription.unsubscribe();
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
      if (channel) {
        void client.removeChannel(channel).catch((err: unknown) => {
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.warn(
              '[Realtime] erro:',
              err instanceof Error ? err.message : 'Falha ao encerrar canal Realtime',
            );
          }
        });
      }
    };
  }, [activeHouseholdId, executeSync, isSyncActive, realtimeReconnectNonce]);

  useEffect(() => {
    if (!isSyncActive || !activeHouseholdId) {
      return;
    }

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      appStateRef.current = nextState;
      if (nextState === 'active') {
        if (!isRealtimeSubscribedRef.current && mountedRef.current) {
          setRealtimeReconnectNonce((prev) => prev + 1);
        }
        void executeSync();
      }
    });

    const hasWindowEvents =
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function' &&
      typeof window.removeEventListener === 'function';

    const handleOnline = () => {
      if (!isRealtimeSubscribedRef.current && mountedRef.current) {
        setRealtimeReconnectNonce((prev) => prev + 1);
      }
      void executeSync();
    };

    if (hasWindowEvents) {
      window.addEventListener('online', handleOnline);
    }

    return () => {
      appStateSub.remove();
      if (hasWindowEvents) {
        window.removeEventListener('online', handleOnline);
      }
    };
  }, [activeHouseholdId, executeSync, isSyncActive]);

  useEffect(() => {
    if (!isSyncActive || !activeHouseholdId || isRealtimeSubscribed) {
      return;
    }

    const timer = setInterval(() => {
      if (appStateRef.current === 'active' && !isSyncingRef.current) {
        void executeSync();
      }
    }, REALTIME_FALLBACK_POLL_MS);

    return () => {
      clearInterval(timer);
    };
  }, [activeHouseholdId, executeSync, isRealtimeSubscribed, isSyncActive]);

  useEffect(() => {
    if (!isSyncActive || !activeHouseholdId || !isRealtimeSubscribed) {
      return;
    }
    const needsRecovery = pendingCount > 0 || state === 'offline' || state === 'error';
    if (!needsRecovery) {
      return;
    }

    const timer = setInterval(() => {
      if (appStateRef.current === 'active' && !isSyncingRef.current) {
        void executeSync();
      }
    }, RECOVERY_INTERVAL_MS);

    return () => {
      clearInterval(timer);
    };
  }, [activeHouseholdId, executeSync, isRealtimeSubscribed, isSyncActive, pendingCount, state]);

  const syncNow = useCallback(async (): Promise<void> => {
    await executeSync();
  }, [executeSync]);

  const resolveConflict = useCallback(
    async (conflictId: string, choice: 'keep_local' | 'keep_remote'): Promise<void> => {
      if (!activeHouseholdId) {
        throw new Error('Sessão familiar indisponível para resolver o conflito.');
      }
      const gateway = getDefaultSupabaseSyncGateway();
      if (!gateway) {
        throw new Error('Conexão com a nuvem indisponível neste aparelho.');
      }

      await resolveEventConflict(
        db,
        writeQueue,
        gateway,
        activeHouseholdId,
        conflictId,
        choice,
      );
      await refreshSummary();
      if (!isSyncingRef.current) {
        void executeSync();
      }
    },
    [activeHouseholdId, db, executeSync, refreshSummary, writeQueue],
  );

  return (
    <SyncContext.Provider
      value={{
        state,
        pendingCount,
        openConflictCount,
        lastSyncAt,
        lastError,
        initialSyncCompleted,
        syncNow,
        resolveConflict,
      }}
    >
      {children}
    </SyncContext.Provider>
  );
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync must be used inside SyncProvider');
  }
  return ctx;
}

import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import { createNodeSqliteExecutor } from '@/db/testing/nodeSqliteAdapter';
import { WriteQueue } from '@/db/writeQueue';
import {
  clearLocalAuthSession,
  loadCachedMembership,
  syncHouseholdMembershipLocally,
  translateAuthError,
  type HouseholdMembership,
} from '@/features/auth/authService';
import {
  createChild,
  getHouseholdSettings,
  listCaregivers,
  listChildren,
} from '@/features/children/childrenService';
import { getTodaySnapshot } from '@/features/history/historyService';
import { logDiaper } from '@/features/logging/loggingService';
import {
  createChunkedStorageAdapter,
  MAX_AUTH_STORAGE_CHUNK_SIZE,
  type RawStorageBackend,
} from '@/platform/authStorage';

function createInspectableBackend(): {
  backend: RawStorageBackend;
  entries: Map<string, string>;
} {
  const entries = new Map<string, string>();
  const backend: RawStorageBackend = {
    async getItem(key: string) {
      return entries.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      if (value.length > 2048) {
        throw new Error(`Value exceeds SecureStore 2048-byte limit: ${value.length}`);
      }
      entries.set(key, value);
    },
    async removeItem(key: string) {
      entries.delete(key);
    },
  };
  return { backend, entries };
}

async function setupMemoryDb() {
  const raw = new DatabaseSync(':memory:');
  const db = createNodeSqliteExecutor(raw);
  const wq = new WriteQueue();
  await migrateDatabase(db);
  return { raw, db, wq };
}

describe('Chunked secure auth storage, caregiver auto-binding, and auth error translation', () => {
  it('chunks values > 4000 chars under 1800 chars, cleans stale chunks on smaller overwrite, and removes cleanly', async () => {
    const { backend, entries } = createInspectableBackend();
    const adapter = createChunkedStorageAdapter(backend);
    const key = 'sb-project-auth-token';

    // > 4000 characters (e.g., 4650 chars -> 3 chunks: 1800 + 1800 + 1050)
    const largeToken = Array.from({ length: 4650 }, (_, idx) =>
      String.fromCharCode(65 + (idx % 26)),
    ).join('');
    expect(largeToken.length).toBe(4650);

    await adapter.setItem(key, largeToken);
    expect(entries.get(`${key}.__chunks`)).toBe('3');
    expect(entries.get(`${key}.__chunk_0`)?.length).toBeLessThanOrEqual(
      MAX_AUTH_STORAGE_CHUNK_SIZE,
    );
    expect(entries.get(`${key}.__chunk_1`)?.length).toBeLessThanOrEqual(
      MAX_AUTH_STORAGE_CHUNK_SIZE,
    );
    expect(entries.get(`${key}.__chunk_2`)?.length).toBe(1050);
    expect(entries.has(key)).toBe(false);
    expect(await adapter.getItem(key)).toBe(largeToken);

    // Overwrite with smaller multi-chunk value (2200 chars -> 2 chunks): __chunk_2 must be removed
    const mediumToken = largeToken.slice(0, 2200);
    await adapter.setItem(key, mediumToken);
    expect(entries.get(`${key}.__chunks`)).toBe('2');
    expect(entries.has(`${key}.__chunk_2`)).toBe(false);
    expect(await adapter.getItem(key)).toBe(mediumToken);

    // Overwrite with short value (320 chars -> unchunked): all chunk keys must be removed
    const smallToken = '{"access_token":"short-jwt"}';
    await adapter.setItem(key, smallToken);
    expect(entries.has(`${key}.__chunks`)).toBe(false);
    expect(entries.has(`${key}.__chunk_0`)).toBe(false);
    expect(entries.has(`${key}.__chunk_1`)).toBe(false);
    expect(entries.get(key)).toBe(smallToken);
    expect(await adapter.getItem(key)).toBe(smallToken);

    // Store > 4000 chars again and removeItem: zero leftover keys
    await adapter.setItem(key, largeToken);
    expect(entries.get(`${key}.__chunks`)).toBe('3');
    await adapter.removeItem(key);
    expect(entries.size).toBe(0);
    expect(await adapter.getItem(key)).toBeNull();
  });

  it('syncs household caregivers locally, points active_caregiver_id to logged-in caregiver, caches offline, and preserves events on sign-out', async () => {
    const { raw, db, wq } = await setupMemoryDb();
    try {
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'America/Sao_Paulo',
      });

      const membership: HouseholdMembership = {
        userId: 'user-uuid-ana',
        email: 'ana@familia.dev',
        householdId: 'household-uuid-1',
        householdName: 'Família Silva',
        role: 'owner',
        caregiverId: 'cg-uuid-ana',
        caregiverName: 'Ana',
        caregivers: [
          {
            id: 'cg-uuid-ana',
            display_name: 'Ana',
            created_at: '2026-12-01T10:00:00.000Z',
            updated_at: '2026-12-01T10:00:00.000Z',
          },
          {
            id: 'cg-uuid-bruno',
            display_name: 'Bruno',
            created_at: '2026-12-01T10:01:00.000Z',
            updated_at: '2026-12-01T10:01:00.000Z',
          },
        ],
      };

      await syncHouseholdMembershipLocally(db, wq, membership);

      const settings = await getHouseholdSettings(db);
      expect(settings.active_caregiver_id).toBe('cg-uuid-ana');

      const localCaregivers = await listCaregivers(db);
      expect(localCaregivers.map((c) => c.display_name)).toEqual(['Ana', 'Bruno']);

      // Logging a diaper with active_caregiver_id automatically attributes it to Ana
      const diaper = await logDiaper(db, wq, {
        childId: child.id,
        type: 'wet',
        caregiverId: settings.active_caregiver_id,
        startAt: '2026-12-21T05:15:00.000Z',
      });
      expect(diaper.caregiver_id).toBe('cg-uuid-ana');

      const snap = await getTodaySnapshot(db, child.id);
      expect(snap?.lastDiaper?.caregiverName).toBe('Ana');

      // Reconstruct offline cached membership for matching userId (and reject wrong userId)
      expect(await loadCachedMembership(db, 'other-user')).toBeNull();
      const cached = await loadCachedMembership(db, 'user-uuid-ana');
      expect(cached).not.toBeNull();
      expect(cached?.householdId).toBe('household-uuid-1');
      expect(cached?.householdName).toBe('Família Silva');
      expect(cached?.email).toBe('ana@familia.dev');
      expect(cached?.caregiverId).toBe('cg-uuid-ana');
      expect(cached?.caregiverName).toBe('Ana');
      expect(cached?.caregivers).toHaveLength(2);

      // Upsert updates caregiver display_name when changed upstream
      await syncHouseholdMembershipLocally(db, wq, {
        ...membership,
        caregiverName: 'Mamãe Ana',
        caregivers: [
          {
            id: 'cg-uuid-ana',
            display_name: 'Mamãe Ana',
            created_at: '2026-12-01T10:00:00.000Z',
            updated_at: '2026-12-21T12:00:00.000Z',
          },
          membership.caregivers[1],
        ],
      });
      const updatedCaregivers = await listCaregivers(db);
      expect(updatedCaregivers.find((c) => c.id === 'cg-uuid-ana')?.display_name).toBe('Mamãe Ana');

      // Signing out clears session keys but preserves child, caregivers, and logged events
      await clearLocalAuthSession(db, wq);
      expect(await loadCachedMembership(db, 'user-uuid-ana')).toBeNull();

      const remainingChildren = await listChildren(db);
      expect(remainingChildren).toHaveLength(1);
      const afterSignOutSnap = await getTodaySnapshot(db, child.id);
      expect(afterSignOutSnap?.totalEventsForChild).toBe(1);
      expect(afterSignOutSnap?.lastDiaper?.event.id).toBe(diaper.id);
    } finally {
      raw.close();
    }
  });

  it('translates invalid credentials, network failures, and unexpected server errors safely into pt-BR', () => {
    expect(
      translateAuthError({
        message: 'Invalid login credentials',
        code: 'invalid_credentials',
        status: 400,
      }),
    ).toBe('E-mail ou senha incorretos.');

    expect(translateAuthError(new Error('Invalid login credentials'))).toBe(
      'E-mail ou senha incorretos.',
    );

    const networkErr = new Error('Network request failed');
    networkErr.name = 'AuthRetryableFetchError';
    expect(translateAuthError(networkErr)).toBe(
      'Sem conexão com a internet. Verifique sua rede e tente novamente.',
    );

    expect(translateAuthError(new TypeError('Failed to fetch'))).toBe(
      'Sem conexão com a internet. Verifique sua rede e tente novamente.',
    );

    const internalErrorMsg = translateAuthError(
      new Error('Postgres PGRST301 internal stack trace secret detail'),
    );
    expect(internalErrorMsg).toBe('Não foi possível autenticar agora. Tente novamente em instantes.');
    expect(internalErrorMsg).not.toContain('PGRST301');
  });
});

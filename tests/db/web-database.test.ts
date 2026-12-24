import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import { LATEST_SCHEMA_VERSION } from '@/db/migrations';
import { createMemorySnapshotStore, openWebDatabase } from '@/db/webDatabase';
import { WriteQueue } from '@/db/writeQueue';
import { createChild, listChildren } from '@/features/children/childrenService';
import { logVolumeEvent } from '@/features/logging/loggingService';
import { countPendingOutbox } from '@/features/sync/outboxRepository';

const LOCAL_WASM_PATH = path.resolve(
  process.cwd(),
  'node_modules',
  'sql.js',
  'dist',
  'sql-wasm.wasm',
);

describe('Web SQLite adapter (sql.js + snapshot persistence)', () => {
  it('initializes sql.js, applies migrations 001 and 002, exports a valid Uint8Array snapshot, and restores data after reload', async () => {
    const store = createMemorySnapshotStore();
    const db = await openWebDatabase({
      snapshotStore: store,
      locateFile: () => LOCAL_WASM_PATH,
    });

    try {
      const migration = await migrateDatabase(db);
      expect(migration).toEqual({ status: 'ready', version: LATEST_SCHEMA_VERSION });

      const wq = new WriteQueue();
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'America/Sao_Paulo',
      });
      const bottle = await logVolumeEvent(db, wq, {
        childId: child.id,
        activityCode: 'bottle',
        amount: 120,
        unit: 'ml',
        startAt: '2026-12-24T03:00:00.000Z',
        note: 'Mamada da madrugada',
      });

      expect(await listChildren(db)).toHaveLength(1);
      expect(await countPendingOutbox(db)).toBe(3); // child + child_preferences + event

      const snapshot = db.exportSnapshot();
      expect(snapshot).toBeInstanceOf(Uint8Array);
      expect(snapshot.byteLength).toBeGreaterThan(0);
      const header = new TextDecoder().decode(snapshot.slice(0, 15));
      expect(header).toBe('SQLite format 3');

      // Rollback preserves consistency on transaction error
      await expect(
        db.withTransactionAsync(async () => {
          await db.runAsync(
            `INSERT INTO household_settings (key, value) VALUES ('tx_test_key', 'temp')`,
          );
          throw new Error('simulated tx failure');
        }),
      ).rejects.toThrow('simulated tx failure');
      const rolledBack = await db.getFirstAsync<{ value: string }>(
        `SELECT value FROM household_settings WHERE key = 'tx_test_key'`,
      );
      expect(rolledBack).toBeNull();

      db.close();

      // Reopen from persisted snapshot and confirm all rows and outbox entries survived
      const reopened = await openWebDatabase({
        snapshotStore: store,
        locateFile: () => LOCAL_WASM_PATH,
      });
      try {
        const recheck = await migrateDatabase(reopened);
        expect(recheck).toEqual({ status: 'ready', version: LATEST_SCHEMA_VERSION });

        const reloadedChildren = await listChildren(reopened);
        expect(reloadedChildren).toHaveLength(1);
        expect(reloadedChildren[0].id).toBe(child.id);
        expect(reloadedChildren[0].display_name).toBe('Helena');

        const reloadedEvent = await reopened.getFirstAsync<{ id: string; note: string | null }>(
          'SELECT id, note FROM events WHERE id = ?',
          [bottle.id],
        );
        expect(reloadedEvent).toEqual({ id: bottle.id, note: 'Mamada da madrugada' });
        expect(await countPendingOutbox(reopened)).toBe(3);
      } finally {
        reopened.close();
      }
    } catch (err) {
      db.close();
      throw err;
    }
  });
});

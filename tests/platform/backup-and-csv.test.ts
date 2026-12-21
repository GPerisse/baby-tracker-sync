import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import { createNodeSqliteExecutor } from '@/db/testing/nodeSqliteAdapter';
import { WriteQueue } from '@/db/writeQueue';
import { createCaregiver, createChild } from '@/features/children/childrenService';
import {
  logDiaper,
  logVolumeEvent,
  startNursing,
  startSleep,
  switchNursingSide,
} from '@/features/logging/loggingService';
import {
  ArchiveSchemaTooNewError,
  ArchiveValidationError,
  commitStagedRestore,
  exportEncryptedBackup,
  restoreFromPayload,
  validateAndStageBackup,
} from '@/platform/backupService';
import { ArchiveDecryptionError, encryptArchiveJson } from '@/platform/crypto';
import { generateScopedChildCsv } from '@/platform/csvExport';
import {
  clearPreRestoreRollback,
  createMemoryRollbackStorage,
  loadPreRestoreRollback,
  savePreRestoreRollback,
} from '@/platform/restoreRollback';

async function newMemoryDb() {
  const raw = new DatabaseSync(':memory:');
  const db = createNodeSqliteExecutor(raw);
  const wq = new WriteQueue();
  await migrateDatabase(db);
  return { raw, db, wq };
}

describe('Encrypted backup, staging restore, and scoped CSV export', () => {
  it('queues a restore after earlier writes, rolls back a failed replacement and protects newer databases', async () => {
    const live = await newMemoryDb();
    const stage = await newMemoryDb();
    try {
      const { encryptedJson } = await exportEncryptedBackup(stage.db, 'example passphrase');
      const preview = await validateAndStageBackup(stage.db, encryptedJson, 'example passphrase');
      const restore = () => commitStagedRestore({ liveDb: live.db, writeQueue: live.wq, preview });
      await createChild(live.db, live.wq, { displayName: 'Mila' });

      preview.payload.counts.children = 1;
      await expect(restore()).rejects.toBeInstanceOf(ArchiveValidationError);
      expect(live.raw.prepare('SELECT display_name FROM children').get()?.display_name).toBe('Mila');
      expect(live.wq.getVersion()).toBe(1);

      preview.payload.counts.children = 0;
      live.raw.exec('PRAGMA user_version = 99');
      await expect(restore()).rejects.toBeInstanceOf(ArchiveValidationError);
      live.raw.exec('PRAGMA user_version = 1');
      const write = createChild(live.db, live.wq, { displayName: 'Leo' });
      const [, result] = await Promise.all([write, restore()]);
      expect(result.rollbackSnapshot.counts.children).toBe(2);
      expect(live.raw.prepare('SELECT COUNT(*) AS n FROM children').get()?.n).toBe(0);
    } finally {
      live.raw.close();
      stage.raw.close();
    }
  });

  it('scopes CSV by local start date, quotes formulas and rejects reversed ranges', async () => {
    const { db, raw, wq } = await newMemoryDb();
    try {
      const child = await createChild(db, wq, { displayName: 'Mila', reportingTimezone: 'America/New_York' });
      for (const startAt of ['2026-03-08T04:59:59.999Z', '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z']) {
        await logDiaper(db, wq, { childId: child.id, type: 'wet', startAt, note: '=1+1' });
      }
      const range = { childId: child.id, startDateKey: '2026-03-08', endDateKey: '2026-03-08' };
      const result = await generateScopedChildCsv(db, range);
      expect(result.rowCount).toBe(1);
      expect(result.csv).toContain("'=1+1");
      const localized = await generateScopedChildCsv(db, { ...range, locale: 'pt-BR' });
      expect(localized.csv).toContain('Criança,Atividade,Situação');
      expect(localized.csv).toContain('Fralda,Concluído');
      expect(localized.csv).toContain('Xixi');
      expect(localized.csv).toContain("'=1+1");
      await expect(generateScopedChildCsv(db, { ...range, endDateKey: '2026-03-07' })).rejects.toThrow(/data final/);
    } finally {
      raw.close();
    }
  });

  it('exports, validates in staging, and restores a full household cleanly while stripping native reminder IDs', async () => {
    const src = await newMemoryDb();
    const staging = await newMemoryDb();
    const dest = await newMemoryDb();

    try {
      const mila = await createChild(src.db, src.wq, {
        displayName: 'Mila',
        reportingTimezone: 'America/New_York',
        preferredVolumeUnit: 'fl_oz',
      });
      const leo = await createChild(src.db, src.wq, {
        displayName: 'Leo',
        reportingTimezone: 'America/New_York',
        preferredVolumeUnit: 'ml',
      });
      const mom = await createCaregiver(src.db, src.wq, 'Mom');

      await logVolumeEvent(src.db, src.wq, {
        childId: mila.id,
        activityCode: 'bottle',
        amount: 4,
        unit: 'fl_oz',
        startAt: '2026-10-10T10:00:00.000Z',
        caregiverId: mom.id,
        note: 'Morning feed, happy',
      });
      await logDiaper(src.db, src.wq, {
        childId: leo.id,
        type: 'both',
        startAt: '2026-10-10T11:00:00.000Z',
      });
      await startSleep(src.db, src.wq, {
        childId: mila.id,
        startAt: '2026-10-10T12:00:00.000Z',
      });
      const nursing = await startNursing(src.db, src.wq, {
        childId: mila.id,
        side: 'left',
        startAt: '2026-10-10T12:05:00.000Z',
      });
      await switchNursingSide(src.db, src.wq, {
        childId: mila.id,
        eventId: nursing.event.id,
        currentSegmentId: nursing.segments[0].id,
        transitionAt: '2026-10-10T12:12:00.000Z',
      });

      // Insert a reminder with an old platform native_schedule_id
      await src.db.runAsync(
        `INSERT INTO reminders (
          id, child_id, activity_code, label, local_time, recurrence, enabled,
          use_generic_message, native_schedule_id, needs_reconcile, created_at, updated_at
        ) VALUES ('rem-1', ?, 'bottle', NULL, '21:00', 'daily', 1, 0, 'old-android-id-123', 0, '2026-10-10T00:00:00Z', '2026-10-10T00:00:00Z')`,
        [mila.id],
      );

      const { encryptedJson, payload } = await exportEncryptedBackup(
        src.db,
        'correct horse battery staple',
        '2026-10-10T12:15:00.000Z',
      );
      expect(payload.counts.children).toBe(2);
      expect(payload.counts.events).toBe(4);
      expect(payload.counts.nursingSegments).toBe(2);

      // Wrong passphrase fails cleanly without touching destination DB
      await expect(
        validateAndStageBackup(staging.db, encryptedJson, 'wrong-pass'),
      ).rejects.toBeInstanceOf(ArchiveDecryptionError);

      // Tampered ciphertext fails cleanly
      const parsed = JSON.parse(encryptedJson);
      parsed.ciphertext = (parsed.ciphertext[0] === 'A' ? 'B' : 'A') + parsed.ciphertext.slice(1);
      await expect(
        validateAndStageBackup(staging.db, JSON.stringify(parsed), 'correct horse battery staple'),
      ).rejects.toBeInstanceOf(ArchiveDecryptionError);

      // Newer schema version rejected cleanly
      const newerPayload = { ...payload, schemaVersion: 99 };
      const newerEncrypted = await encryptArchiveJson(
        JSON.stringify(newerPayload),
        'correct horse battery staple',
      );
      await expect(
        validateAndStageBackup(staging.db, newerEncrypted, 'correct horse battery staple'),
      ).rejects.toBeInstanceOf(ArchiveSchemaTooNewError);

      // Valid staging + commit restore on destination
      const preview = await validateAndStageBackup(
        staging.db,
        encryptedJson,
        'correct horse battery staple',
      );
      expect([...preview.childNames].sort()).toEqual(['Leo', 'Mila']);
      expect(preview.eventCount).toBe(4);
      expect(preview.activeTimerCount).toBe(2);

      await commitStagedRestore({
        liveDb: dest.db,
        writeQueue: dest.wq,
        preview,
      });

      const restoredRem = await dest.db.getFirstAsync<{
        native_schedule_id: string | null;
        needs_reconcile: number;
      }>('SELECT native_schedule_id, needs_reconcile FROM reminders WHERE id = ?', ['rem-1']);
      expect(restoredRem?.native_schedule_id).toBeNull();
      expect(restoredRem?.needs_reconcile).toBe(1);

      // Scoped CSV export only includes Mila's events on 2026-10-10
      const csvRes = await generateScopedChildCsv(dest.db, {
        childId: mila.id,
        startDateKey: '2026-10-10',
        endDateKey: '2026-10-10',
        nowIso: '2026-10-10T12:20:00.000Z',
      });
      expect(csvRes.rowCount).toBe(3);
      expect(csvRes.csv).toContain('"Morning feed, happy"');
      expect(csvRes.csv).not.toContain('Leo');
    } finally {
      src.raw.close();
      staging.raw.close();
      dest.raw.close();
    }
  });

  it('persists, validates, clears pre-restore rollback snapshots and restores previous household via restoreFromPayload', async () => {
    const live = await newMemoryDb();
    const incomingSrc = await newMemoryDb();
    const staging = await newMemoryDb();
    const storage = createMemoryRollbackStorage();

    try {
      expect(await loadPreRestoreRollback(storage)).toBeNull();

      // Original household on phone: Mila + caregiver Ana + bottle + diaper
      const mila = await createChild(live.db, live.wq, {
        displayName: 'Mila',
        reportingTimezone: 'America/Sao_Paulo',
        preferredVolumeUnit: 'ml',
      });
      const ana = await createCaregiver(live.db, live.wq, 'Ana');
      await logVolumeEvent(live.db, live.wq, {
        childId: mila.id,
        activityCode: 'bottle',
        amount: 120,
        unit: 'ml',
        startAt: '2026-10-11T05:00:00.000Z',
        caregiverId: ana.id,
        note: 'Mamou tudo',
      });
      await logDiaper(live.db, live.wq, {
        childId: mila.id,
        type: 'both',
        startAt: '2026-10-11T05:20:00.000Z',
        caregiverId: ana.id,
      });

      // Incoming backup from another household: Noah
      const noah = await createChild(incomingSrc.db, incomingSrc.wq, {
        displayName: 'Noah',
        reportingTimezone: 'UTC',
      });
      await startSleep(incomingSrc.db, incomingSrc.wq, {
        childId: noah.id,
        startAt: '2026-10-11T06:00:00.000Z',
      });

      const { encryptedJson } = await exportEncryptedBackup(
        incomingSrc.db,
        'family-secret',
        '2026-10-11T06:05:00.000Z',
      );
      const preview = await validateAndStageBackup(staging.db, encryptedJson, 'family-secret');

      const { rollbackSnapshot } = await commitStagedRestore({
        liveDb: live.db,
        writeQueue: live.wq,
        preview,
        nowIso: '2026-10-11T06:10:00.000Z',
      });

      await savePreRestoreRollback(rollbackSnapshot, storage);

      // Verify live DB currently holds Noah
      const afterReplaceChildren = await live.db.getAllAsync<{ display_name: string }>(
        'SELECT display_name FROM children',
      );
      expect(afterReplaceChildren.map((c) => c.display_name)).toEqual(['Noah']);

      // Load rollback snapshot from storage and restore previous household
      const loadedRollback = await loadPreRestoreRollback(storage);
      expect(loadedRollback).not.toBeNull();
      expect(loadedRollback?.counts.children).toBe(1);
      expect(loadedRollback?.counts.events).toBe(2);

      // Guard: restoreFromPayload refuses to overwrite a newer local schema
      live.raw.exec('PRAGMA user_version = 99');
      await expect(
        restoreFromPayload({
          liveDb: live.db,
          writeQueue: live.wq,
          payload: loadedRollback!,
        }),
      ).rejects.toBeInstanceOf(ArchiveValidationError);
      live.raw.exec('PRAGMA user_version = 1');

      await restoreFromPayload({
        liveDb: live.db,
        writeQueue: live.wq,
        payload: loadedRollback!,
      });

      const recoveredChildren = await live.db.getAllAsync<{ id: string; display_name: string }>(
        'SELECT id, display_name FROM children',
      );
      expect(recoveredChildren).toEqual([{ id: mila.id, display_name: 'Mila' }]);

      const recoveredBottle = await live.db.getFirstAsync<{ amount_ml: number; note: string }>(
        `SELECT ve.amount_ml, e.note
         FROM volume_entries ve
         JOIN events e ON e.id = ve.event_id`,
      );
      expect(recoveredBottle).toEqual({ amount_ml: 120, note: 'Mamou tudo' });

      const recoveredEventsCount = await live.db.getFirstAsync<{ c: number }>(
        'SELECT COUNT(*) AS c FROM events',
      );
      expect(recoveredEventsCount?.c).toBe(2);

      // Clear rollback file and confirm load returns null
      expect(await clearPreRestoreRollback(storage)).toBe(true);
      expect(await loadPreRestoreRollback(storage)).toBeNull();

      // Corrupt JSON or malformed structure returns null safely without throwing
      await storage.write('{not-valid-json');
      expect(await loadPreRestoreRollback(storage)).toBeNull();

      await storage.write(JSON.stringify({ formatVersion: 1, schemaVersion: 1 }));
      expect(await loadPreRestoreRollback(storage)).toBeNull();
    } finally {
      live.raw.close();
      incomingSrc.raw.close();
      staging.raw.close();
    }
  });
});

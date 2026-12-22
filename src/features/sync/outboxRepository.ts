import type { SqliteExecutor, SyncConflictRow, SyncOutboxRow } from '@/db/types';
import type { EnqueueOutboxInput, RecordSyncConflictInput } from './syncTypes';

export async function enqueueOutboxEntry(
  db: SqliteExecutor,
  entry: EnqueueOutboxInput,
): Promise<void> {
  const existingUnsent = await db.getFirstAsync<SyncOutboxRow>(
    `SELECT * FROM sync_outbox
     WHERE entity_type = ? AND entity_id = ? AND status IN ('pending', 'failed')
     ORDER BY created_at ASC, rowid ASC
     LIMIT 1`,
    [entry.entityType, entry.entityId],
  );

  if (existingUnsent) {
    if (
      existingUnsent.action === 'upsert' &&
      existingUnsent.base_revision === null &&
      entry.action === 'delete'
    ) {
      await db.runAsync('DELETE FROM sync_outbox WHERE operation_id = ?', [
        existingUnsent.operation_id,
      ]);
      return;
    }

    const preservedBaseRevision = existingUnsent.base_revision;
    const nextAction = entry.action === 'delete' ? 'delete' : 'upsert';

    await db.runAsync(
      `UPDATE sync_outbox
       SET action = ?,
           base_revision = ?,
           payload_json = ?,
           status = 'pending',
           attempts = 0,
           last_error = NULL,
           updated_at = ?
       WHERE operation_id = ?`,
      [
        nextAction,
        preservedBaseRevision,
        entry.payloadJson,
        entry.nowIso,
        existingUnsent.operation_id,
      ],
    );
    return;
  }

  await db.runAsync(
    `INSERT INTO sync_outbox (
      operation_id, entity_type, entity_id, action, base_revision,
      payload_json, status, attempts, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?)
    ON CONFLICT(operation_id) DO UPDATE SET
      action = excluded.action,
      base_revision = excluded.base_revision,
      payload_json = excluded.payload_json,
      status = 'pending',
      attempts = 0,
      last_error = NULL,
      updated_at = excluded.updated_at`,
    [
      entry.operationId,
      entry.entityType,
      entry.entityId,
      entry.action,
      entry.baseRevision,
      entry.payloadJson,
      entry.nowIso,
      entry.nowIso,
    ],
  );
}

export async function listPendingOutbox(db: SqliteExecutor): Promise<SyncOutboxRow[]> {
  return await db.getAllAsync<SyncOutboxRow>(
    `SELECT * FROM sync_outbox
     WHERE status IN ('pending', 'failed')
     ORDER BY created_at ASC, rowid ASC`,
  );
}

export async function countPendingOutbox(db: SqliteExecutor): Promise<number> {
  const row = await db.getFirstAsync<{ c: number }>(
    "SELECT COUNT(*) AS c FROM sync_outbox WHERE status IN ('pending', 'failed')",
  );
  return row?.c ?? 0;
}

export async function countUnattemptedOutbox(db: SqliteExecutor): Promise<number> {
  const row = await db.getFirstAsync<{ c: number }>(
    "SELECT COUNT(*) AS c FROM sync_outbox WHERE status = 'pending' AND attempts = 0",
  );
  return row?.c ?? 0;
}

export async function getFirstFailedOutbox(db: SqliteExecutor): Promise<SyncOutboxRow | null> {
  return await db.getFirstAsync<SyncOutboxRow>(
    `SELECT * FROM sync_outbox
     WHERE status = 'failed'
     ORDER BY updated_at DESC, rowid DESC
     LIMIT 1`,
  );
}

export async function countOpenConflicts(db: SqliteExecutor): Promise<number> {
  const row = await db.getFirstAsync<{ c: number }>(
    "SELECT COUNT(*) AS c FROM sync_conflicts WHERE status = 'open'",
  );
  return row?.c ?? 0;
}

export async function listOpenConflicts(db: SqliteExecutor): Promise<SyncConflictRow[]> {
  return await db.getAllAsync<SyncConflictRow>(
    `SELECT * FROM sync_conflicts
     WHERE status = 'open'
     ORDER BY created_at DESC, id DESC`,
  );
}

export async function markOutboxDone(
  db: SqliteExecutor,
  operationId: string,
): Promise<void> {
  await db.runAsync('DELETE FROM sync_outbox WHERE operation_id = ?', [operationId]);
}

export async function markOutboxFailed(
  db: SqliteExecutor,
  operationId: string,
  errorMsg: string,
  nowIso: string = new Date().toISOString(),
): Promise<void> {
  await db.runAsync(
    `UPDATE sync_outbox
     SET status = 'failed',
         attempts = attempts + 1,
         last_error = ?,
         updated_at = ?
     WHERE operation_id = ?`,
    [errorMsg, nowIso, operationId],
  );
}

export async function markOutboxConflict(
  db: SqliteExecutor,
  operationId: string,
  nowIso: string = new Date().toISOString(),
): Promise<void> {
  await db.runAsync(
    `UPDATE sync_outbox
     SET status = 'conflict',
         updated_at = ?
     WHERE operation_id = ?`,
    [nowIso, operationId],
  );
}

export async function recordSyncConflict(
  db: SqliteExecutor,
  conflict: RecordSyncConflictInput,
): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_conflicts (
      id, entity_type, entity_id, operation_id,
      local_payload_json, remote_payload_json,
      base_revision, remote_revision, reason, status, created_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, NULL)`,
    [
      conflict.id,
      conflict.entityType,
      conflict.entityId,
      conflict.operationId,
      conflict.localPayloadJson,
      conflict.remotePayloadJson,
      conflict.baseRevision,
      conflict.remoteRevision,
      conflict.reason,
      conflict.createdAt,
    ],
  );
}

export async function markConflictResolved(
  db: SqliteExecutor,
  conflictId: string,
  nowIso: string,
): Promise<void> {
  await db.runAsync(
    `UPDATE sync_conflicts
     SET status = 'resolved',
         resolved_at = ?
     WHERE id = ?`,
    [nowIso, conflictId],
  );
}

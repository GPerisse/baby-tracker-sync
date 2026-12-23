import type {
  ActivityCode,
  ActivityTypeRow,
  CaregiverRow,
  ChildPreferenceRow,
  ChildRow,
  DiaperEntryRow,
  EventRow,
  EventStatus,
  NursingSegmentRow,
  NursingSide,
  SqliteExecutor,
  SyncConflictRow,
  SyncEntityType,
  SyncOutboxRow,
  VolumeEntryRow,
  VolumeUnit,
} from '@/db/types';
import type { WriteQueue } from '@/db/writeQueue';
import { isNetworkAuthError } from '@/features/auth/authService';
import { defaultDomainDeps, type DomainDeps } from '@/features/common/clock';
import { NotFoundError, ValidationError } from '@/features/common/errors';
import {
  countOpenConflicts,
  countPendingOutbox,
  enqueueOutboxEntry,
  listPendingOutbox,
  markConflictResolved,
  markOutboxConflict,
  markOutboxDone,
  markOutboxFailed,
  recordSyncConflict,
} from './outboxRepository';
import { DEFAULT_SYNC_TIMEOUT_MS, SyncTimeoutError } from './supabaseSyncGateway';
import {
  normalizeNullableUtcIso,
  normalizeUtcIso,
  type FullSyncResult,
  type RemoteEventRecord,
  type SyncedChildPreferencesPayload,
  type SyncedEventBundle,
  type SyncRemoteGateway,
  type SyncStatusSummary,
} from './syncTypes';

export interface SyncRunOptions {
  timeoutMs?: number;
}

const VALID_ACTIVITIES: readonly ActivityCode[] = [
  'bottle',
  'nursing',
  'diaper',
  'sleep',
  'pumping',
  'note',
];
const VALID_VOLUME_UNITS: readonly VolumeUnit[] = ['ml', 'fl_oz'];
const VALID_SIDES: readonly NursingSide[] = ['left', 'right'];
const VALID_STATUSES: readonly EventStatus[] = ['active', 'completed'];

function assertHouseholdId(householdId: string): string {
  const trimmed = householdId.trim();
  if (!trimmed) {
    throw new ValidationError('INVALID_HOUSEHOLD_ID', 'Família não identificada para sincronizar.');
  }
  return trimmed;
}

function isErrorRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function logDevSyncWarning(context: string, detail: unknown): void {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.warn('[Sync]', context, detail);
  }
}

function extractDetailedErrorMessage(error: unknown): string | null {
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (isErrorRecord(error)) {
    const parts: string[] = [];
    if (typeof error.code === 'string' && error.code.trim()) {
      parts.push(`[${error.code.trim()}]`);
    }
    if (typeof error.message === 'string' && error.message.trim()) {
      parts.push(error.message.trim());
    }
    if (typeof error.details === 'string' && error.details.trim()) {
      parts.push(error.details.trim());
    }
    if (typeof error.hint === 'string' && error.hint.trim()) {
      parts.push(`Dica: ${error.hint.trim()}`);
    }
    return parts.length > 0 ? parts.join(' — ') : null;
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  return null;
}

function toFriendlySyncError(error: unknown): string {
  if (error instanceof SyncTimeoutError) {
    return 'A sincronização demorou demais para responder. Verifique sua conexão e tente novamente.';
  }
  if (isNetworkAuthError(error)) {
    return 'Sem conexão com a internet. Os registros serão enviados automaticamente assim que a rede voltar.';
  }
  const detail = extractDetailedErrorMessage(error);
  if (detail) {
    return `Não foi possível sincronizar: ${detail}`;
  }
  return 'Não foi possível sincronizar este registro agora. Nova tentativa será feita em breve.';
}

function runWithTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new SyncTimeoutError(label, timeoutMs));
    }, timeoutMs);

    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function wrapGatewayWithTimeout(
  gateway: SyncRemoteGateway,
  timeoutMs: number,
): SyncRemoteGateway {
  return {
    pushChild: (hid, child) =>
      runWithTimeout(gateway.pushChild(hid, child), timeoutMs, 'pushChild'),
    pushChildPreferences: (hid, childId, preferences) =>
      runWithTimeout(
        gateway.pushChildPreferences(hid, childId, preferences),
        timeoutMs,
        'pushChildPreferences',
      ),
    pushCaregiver: (hid, caregiver, action) =>
      runWithTimeout(gateway.pushCaregiver(hid, caregiver, action), timeoutMs, 'pushCaregiver'),
    pushEvent: (hid, input) =>
      runWithTimeout(gateway.pushEvent(hid, input), timeoutMs, 'pushEvent'),
    pullHouseholdData: (hid, sinceIso) =>
      runWithTimeout(gateway.pullHouseholdData(hid, sinceIso), timeoutMs, 'pullHouseholdData'),
  };
}

function getOutboxPriority(row: SyncOutboxRow): number {
  if (row.action === 'upsert') {
    if (row.entity_type === 'caregiver') return 0;
    if (row.entity_type === 'child') return 1;
    if (row.entity_type === 'child_preferences') return 2;
    return 3;
  }
  if (row.entity_type === 'event') return 4;
  if (row.entity_type === 'child_preferences') return 5;
  if (row.entity_type === 'child') return 6;
  return 7;
}

function normalizeEventRow(ev: EventRow): EventRow {
  if (!ev.id?.trim() || !ev.child_id?.trim()) {
    throw new ValidationError('INVALID_EVENT', 'Evento inválido para sincronização.');
  }
  if (!VALID_ACTIVITIES.includes(ev.activity_code)) {
    throw new ValidationError('INVALID_ACTIVITY', 'Tipo de atividade inválido.');
  }
  if (!VALID_STATUSES.includes(ev.status)) {
    throw new ValidationError('INVALID_STATUS', 'Status de evento inválido.');
  }
  const startAt = normalizeUtcIso(ev.start_at);
  const endAt = normalizeNullableUtcIso(ev.end_at);
  if (endAt !== null && Date.parse(endAt) < Date.parse(startAt)) {
    throw new ValidationError('END_BEFORE_START', 'Término anterior ao início no evento remoto.');
  }
  return {
    id: ev.id.trim(),
    child_id: ev.child_id.trim(),
    caregiver_id: ev.caregiver_id?.trim() || null,
    activity_code: ev.activity_code,
    start_at: startAt,
    end_at: endAt,
    status: ev.status,
    recorded_timezone: ev.recorded_timezone?.trim() || 'UTC',
    note: ev.note ?? null,
    revision: Math.max(1, Math.trunc(ev.revision || 1)),
    last_operation_id: ev.last_operation_id?.trim() || null,
    created_at: normalizeUtcIso(ev.created_at),
    updated_at: normalizeUtcIso(ev.updated_at),
  };
}

function normalizeSegments(eventId: string, segments: NursingSegmentRow[]): NursingSegmentRow[] {
  return segments
    .filter(
      (seg) =>
        seg.event_id === eventId &&
        Boolean(seg.id?.trim()) &&
        VALID_SIDES.includes(seg.side) &&
        Number.isFinite(seg.segment_index) &&
        seg.segment_index >= 0,
    )
    .map((seg) => ({
      id: seg.id.trim(),
      event_id: eventId,
      side: seg.side,
      segment_index: Math.trunc(seg.segment_index),
      start_at: normalizeUtcIso(seg.start_at),
      end_at: normalizeNullableUtcIso(seg.end_at),
    }))
    .sort((a, b) => a.segment_index - b.segment_index);
}

function normalizeVolume(eventId: string, volume: VolumeEntryRow | null): VolumeEntryRow | null {
  if (!volume) return null;
  if (
    !Number.isFinite(volume.amount_ml) ||
    volume.amount_ml < 0 ||
    !Number.isFinite(volume.entered_amount) ||
    volume.entered_amount < 0 ||
    !VALID_VOLUME_UNITS.includes(volume.entered_unit)
  ) {
    throw new ValidationError('INVALID_VOLUME', 'Volume remoto inválido.');
  }
  return {
    event_id: eventId,
    amount_ml: volume.amount_ml,
    entered_amount: volume.entered_amount,
    entered_unit: volume.entered_unit,
  };
}

function normalizeDiaper(eventId: string, diaper: DiaperEntryRow | null): DiaperEntryRow | null {
  if (!diaper) return null;
  const isWet = diaper.is_wet === 1 ? 1 : 0;
  const isDirty = diaper.is_dirty === 1 ? 1 : 0;
  if (isWet === 0 && isDirty === 0) {
    throw new ValidationError('INVALID_DIAPER', 'Fralda remota inválida.');
  }
  return {
    event_id: eventId,
    is_wet: isWet,
    is_dirty: isDirty,
  };
}

function normalizeEventBundle(bundle: SyncedEventBundle): SyncedEventBundle {
  const event = normalizeEventRow(bundle.event);
  return {
    event,
    segments: normalizeSegments(event.id, bundle.segments ?? []),
    volume: normalizeVolume(event.id, bundle.volume ?? null),
    diaper: normalizeDiaper(event.id, bundle.diaper ?? null),
    deletedAt: normalizeNullableUtcIso(bundle.deletedAt),
    forcePush: bundle.forcePush,
  };
}

function parseEventBundleJson(rawJson: string): SyncedEventBundle {
  const parsed = JSON.parse(rawJson) as SyncedEventBundle;
  return normalizeEventBundle(parsed);
}

async function readLocalEventBundle(
  db: SqliteExecutor,
  eventId: string,
): Promise<SyncedEventBundle | null> {
  const event = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [eventId]);
  if (!event) return null;

  const [segments, volume, diaper] = await Promise.all([
    db.getAllAsync<NursingSegmentRow>(
      'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
      [eventId],
    ),
    db.getFirstAsync<VolumeEntryRow>('SELECT * FROM volume_entries WHERE event_id = ?', [eventId]),
    db.getFirstAsync<DiaperEntryRow>('SELECT * FROM diaper_entries WHERE event_id = ?', [eventId]),
  ]);

  return {
    event,
    segments,
    volume,
    diaper,
  };
}

async function applyEventBundleToLocalDb(
  db: SqliteExecutor,
  bundle: SyncedEventBundle,
): Promise<void> {
  const normalized = normalizeEventBundle(bundle);
  const ev = normalized.event;

  if (normalized.deletedAt) {
    await db.runAsync('DELETE FROM events WHERE id = ?', [ev.id]);
    return;
  }

  const childExists = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM children WHERE id = ?',
    [ev.child_id],
  );
  if (!childExists) {
    return;
  }

  let resolvedCaregiverId: string | null = ev.caregiver_id;
  if (resolvedCaregiverId) {
    const cgExists = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM caregivers WHERE id = ?',
      [resolvedCaregiverId],
    );
    if (!cgExists) {
      resolvedCaregiverId = null;
    }
  }

  await db.runAsync(
    `INSERT INTO events (
      id, child_id, caregiver_id, activity_code, start_at, end_at, status,
      recorded_timezone, note, revision, last_operation_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      child_id = excluded.child_id,
      caregiver_id = excluded.caregiver_id,
      activity_code = excluded.activity_code,
      start_at = excluded.start_at,
      end_at = excluded.end_at,
      status = excluded.status,
      recorded_timezone = excluded.recorded_timezone,
      note = excluded.note,
      revision = excluded.revision,
      last_operation_id = excluded.last_operation_id,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
    [
      ev.id,
      ev.child_id,
      resolvedCaregiverId,
      ev.activity_code,
      ev.start_at,
      ev.end_at,
      ev.status,
      ev.recorded_timezone,
      ev.note,
      ev.revision,
      ev.last_operation_id,
      ev.created_at,
      ev.updated_at,
    ],
  );

  await db.runAsync('DELETE FROM nursing_segments WHERE event_id = ?', [ev.id]);
  for (const seg of normalized.segments) {
    await db.runAsync(
      `INSERT INTO nursing_segments (id, event_id, side, segment_index, start_at, end_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [seg.id, ev.id, seg.side, seg.segment_index, seg.start_at, seg.end_at],
    );
  }

  await db.runAsync('DELETE FROM volume_entries WHERE event_id = ?', [ev.id]);
  if (normalized.volume) {
    await db.runAsync(
      `INSERT INTO volume_entries (event_id, amount_ml, entered_amount, entered_unit)
       VALUES (?, ?, ?, ?)`,
      [
        ev.id,
        normalized.volume.amount_ml,
        normalized.volume.entered_amount,
        normalized.volume.entered_unit,
      ],
    );
  }

  await db.runAsync('DELETE FROM diaper_entries WHERE event_id = ?', [ev.id]);
  if (normalized.diaper) {
    await db.runAsync(
      `INSERT INTO diaper_entries (event_id, is_wet, is_dirty)
       VALUES (?, ?, ?)`,
      [ev.id, normalized.diaper.is_wet, normalized.diaper.is_dirty],
    );
  }
}

async function upsertSettingInTx(
  db: SqliteExecutor,
  key: string,
  value: string,
): Promise<void> {
  await db.runAsync(
    `INSERT INTO household_settings (key, value)
     VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}

type ForeignKeyDependency = 'child' | 'caregiver';

function detectMissingForeignKey(error: unknown): ForeignKeyDependency | null {
  const detail = extractDetailedErrorMessage(error)?.toLowerCase() ?? '';
  const code =
    isErrorRecord(error) && typeof error.code === 'string'
      ? error.code.trim()
      : '';
  const isFkError = code === '23503' || detail.includes('23503');

  if (detail.includes('events_child_id_fkey') || (isFkError && detail.includes('child_id'))) {
    return 'child';
  }
  if (
    detail.includes('events_caregiver_id_fkey') ||
    (isFkError && detail.includes('caregiver_id'))
  ) {
    return 'caregiver';
  }
  return null;
}

async function pushEventWithDependencyRecovery(
  db: SqliteExecutor,
  timedGateway: SyncRemoteGateway,
  householdId: string,
  input: {
    operationId: string;
    action: 'upsert' | 'delete';
    baseRevision: number | null;
    force: boolean;
    event: EventRow;
    segments: NursingSegmentRow[];
    volume: VolumeEntryRow | null;
    diaper: DiaperEntryRow | null;
  },
): Promise<Awaited<ReturnType<SyncRemoteGateway['pushEvent']>>> {
  try {
    return await timedGateway.pushEvent(householdId, input);
  } catch (err) {
    const missingDep = detectMissingForeignKey(err);
    if (!missingDep) {
      throw err;
    }

    if (missingDep === 'child') {
      const child = await db.getFirstAsync<ChildRow>('SELECT * FROM children WHERE id = ?', [
        input.event.child_id,
      ]);
      if (!child) {
        throw err;
      }
      const prefs = await db.getAllAsync<ChildPreferenceRow>(
        'SELECT * FROM child_preferences WHERE child_id = ? ORDER BY sort_order ASC, activity_code ASC',
        [child.id],
      );
      await timedGateway.pushChild(householdId, child);
      await timedGateway.pushChildPreferences(householdId, child.id, prefs);
      return await timedGateway.pushEvent(householdId, input);
    }

    if (missingDep === 'caregiver' && input.event.caregiver_id) {
      const caregiver = await db.getFirstAsync<CaregiverRow>(
        'SELECT * FROM caregivers WHERE id = ?',
        [input.event.caregiver_id],
      );
      if (caregiver) {
        await timedGateway.pushCaregiver(householdId, caregiver, 'upsert');
        return await timedGateway.pushEvent(householdId, input);
      }
      return await timedGateway.pushEvent(householdId, {
        ...input,
        event: {
          ...input.event,
          caregiver_id: null,
        },
      });
    }

    throw err;
  }
}

export async function pushPendingOutbox(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  gateway: SyncRemoteGateway,
  householdId: string,
  deps: DomainDeps = defaultDomainDeps,
  options?: SyncRunOptions,
): Promise<{
  pushedCount: number;
  conflictCount: number;
  abortedByError: boolean;
  lastError: string | null;
  isNetworkError: boolean;
}> {
  const hid = assertHouseholdId(householdId);
  const timeoutMs =
    options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_SYNC_TIMEOUT_MS;
  const timedGateway = wrapGatewayWithTimeout(gateway, timeoutMs);
  const rawQueue = await listPendingOutbox(db);

  const orderedQueue = rawQueue
    .map((item, fifoIdx) => ({ item, fifoIdx, priority: getOutboxPriority(item) }))
    .sort((a, b) =>
      a.priority !== b.priority ? a.priority - b.priority : a.fifoIdx - b.fifoIdx,
    )
    .map((entry) => entry.item);

  let pushedCount = 0;
  let conflictCount = 0;

  for (const item of orderedQueue) {
    const nowIso = deps.clock().toISOString();
    try {
      if (item.entity_type === 'caregiver') {
        const caregiver = JSON.parse(item.payload_json) as CaregiverRow;
        await timedGateway.pushCaregiver(hid, caregiver, item.action);
        await writeQueue.enqueue(
          async () => {
            await db.withTransactionAsync(async () => {
              await markOutboxDone(db, item.operation_id);
            });
          },
          { notify: false },
        );
        pushedCount += 1;
      } else if (item.entity_type === 'child') {
        const child = JSON.parse(item.payload_json) as ChildRow;
        await timedGateway.pushChild(hid, child);
        await writeQueue.enqueue(
          async () => {
            await db.withTransactionAsync(async () => {
              await markOutboxDone(db, item.operation_id);
            });
          },
          { notify: false },
        );
        pushedCount += 1;
      } else if (item.entity_type === 'child_preferences') {
        const parsed = JSON.parse(item.payload_json) as SyncedChildPreferencesPayload;
        await timedGateway.pushChildPreferences(hid, parsed.childId, parsed.preferences);
        await writeQueue.enqueue(
          async () => {
            await db.withTransactionAsync(async () => {
              await markOutboxDone(db, item.operation_id);
            });
          },
          { notify: false },
        );
        pushedCount += 1;
      } else if (item.entity_type === 'event') {
        const bundle = parseEventBundleJson(item.payload_json);
        const result = await pushEventWithDependencyRecovery(db, timedGateway, hid, {
          operationId: item.operation_id,
          action: item.action,
          baseRevision: item.base_revision,
          force: Boolean(bundle.forcePush),
          event: bundle.event,
          segments: bundle.segments,
          volume: bundle.volume,
          diaper: bundle.diaper,
        });

        if (result.status === 'applied' || result.status === 'duplicate') {
          await writeQueue.enqueue(
            async () => {
              await db.withTransactionAsync(async () => {
                if (item.action === 'upsert') {
                  const updatedIso = result.updatedAt
                    ? normalizeUtcIso(result.updatedAt)
                    : null;
                  await db.runAsync(
                    `UPDATE events
                     SET revision = ?,
                         updated_at = COALESCE(?, updated_at)
                     WHERE id = ?`,
                    [result.revision, updatedIso, bundle.event.id],
                  );
                }
                await markOutboxDone(db, item.operation_id);
              });
            },
            { notify: false },
          );
          pushedCount += 1;
        } else if (result.status === 'conflict') {
          const normalizedRemote = normalizeEventBundle(result.remote);
          const cleanLocal: SyncedEventBundle = {
            event: bundle.event,
            segments: bundle.segments,
            volume: bundle.volume,
            diaper: bundle.diaper,
          };

          await writeQueue.enqueue(async () => {
            await db.withTransactionAsync(async () => {
              await markOutboxConflict(db, item.operation_id, nowIso);
              const existingConflict = await db.getFirstAsync<{ id: string }>(
                "SELECT id FROM sync_conflicts WHERE operation_id = ? AND status = 'open'",
                [item.operation_id],
              );
              if (!existingConflict) {
                await recordSyncConflict(db, {
                  id: deps.uuid(),
                  entityType: 'event',
                  entityId: item.entity_id,
                  operationId: item.operation_id,
                  localPayloadJson: JSON.stringify(cleanLocal),
                  remotePayloadJson: JSON.stringify(normalizedRemote),
                  baseRevision: item.base_revision,
                  remoteRevision: result.remoteRevision,
                  reason: 'revision_conflict',
                  createdAt: nowIso,
                });
              }
            });
          });
          conflictCount += 1;
        }
      }
    } catch (err) {
      const networkErr = isNetworkAuthError(err);
      const friendlyMsg = toFriendlySyncError(err);
      logDevSyncWarning(
        `pushPendingOutbox falhou em ${item.entity_type} (${item.action}):`,
        extractDetailedErrorMessage(err) ?? friendlyMsg,
      );
      await writeQueue.enqueue(
        async () => {
          await db.withTransactionAsync(async () => {
            await markOutboxFailed(db, item.operation_id, friendlyMsg, nowIso);
          });
        },
        { notify: false },
      );
      return {
        pushedCount,
        conflictCount,
        abortedByError: true,
        lastError: friendlyMsg,
        isNetworkError: networkErr,
      };
    }
  }

  return {
    pushedCount,
    conflictCount,
    abortedByError: false,
    lastError: null,
    isNetworkError: false,
  };
}

function buildRemoteEventBundle(
  rawEv: RemoteEventRecord,
  segmentsByEvent: Map<string, NursingSegmentRow[]>,
  volumeByEvent: Map<string, VolumeEntryRow>,
  diaperByEvent: Map<string, DiaperEntryRow>,
): SyncedEventBundle {
  return normalizeEventBundle({
    event: {
      id: rawEv.id,
      child_id: rawEv.child_id,
      caregiver_id: rawEv.caregiver_id,
      activity_code: rawEv.activity_code,
      start_at: rawEv.start_at,
      end_at: rawEv.end_at,
      status: rawEv.status,
      recorded_timezone: rawEv.recorded_timezone,
      note: rawEv.note,
      revision: rawEv.revision,
      last_operation_id: rawEv.last_operation_id,
      created_at: rawEv.created_at,
      updated_at: rawEv.updated_at,
    },
    segments: segmentsByEvent.get(rawEv.id) ?? [],
    volume: volumeByEvent.get(rawEv.id) ?? null,
    diaper: diaperByEvent.get(rawEv.id) ?? null,
    deletedAt: rawEv.deleted_at ?? null,
  });
}

export async function pullRemoteChanges(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  gateway: SyncRemoteGateway,
  householdId: string,
  deps: DomainDeps = defaultDomainDeps,
  options?: SyncRunOptions,
): Promise<{ pulledCount: number; conflictCount: number; cursorAt: string }> {
  const hid = assertHouseholdId(householdId);
  const timeoutMs =
    options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_SYNC_TIMEOUT_MS;
  const timedGateway = wrapGatewayWithTimeout(gateway, timeoutMs);

  const cursorRows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM household_settings WHERE key IN ('sync_cursor_at', 'sync_household_id')",
  );
  const cursorMap = new Map(cursorRows.map((r) => [r.key, r.value]));
  const storedHouseholdId = cursorMap.get('sync_household_id')?.trim() || null;
  const storedCursor = cursorMap.get('sync_cursor_at')?.trim() || null;
  const sinceIso = storedHouseholdId === hid && storedCursor ? storedCursor : null;

  const snapshot = await timedGateway.pullHouseholdData(hid, sinceIso);
  const nowIso = deps.clock().toISOString();
  const fetchedAt = normalizeUtcIso(snapshot.fetchedAt || nowIso);

  const segmentsByEvent = new Map<string, NursingSegmentRow[]>();
  for (const seg of snapshot.nursingSegments) {
    const list = segmentsByEvent.get(seg.event_id) ?? [];
    list.push(seg);
    segmentsByEvent.set(seg.event_id, list);
  }
  const volumeByEvent = new Map<string, VolumeEntryRow>(
    snapshot.volumeEntries.map((vol) => [vol.event_id, vol]),
  );
  const diaperByEvent = new Map<string, DiaperEntryRow>(
    snapshot.diaperEntries.map((dia) => [dia.event_id, dia]),
  );

  let pulledCount = 0;
  let conflictCount = 0;

  await writeQueue.enqueue(
    async () => {
      await db.withTransactionAsync(async () => {
      const outboxRows = await db.getAllAsync<SyncOutboxRow>('SELECT * FROM sync_outbox');
      const openConflictRows = await db.getAllAsync<SyncConflictRow>(
        "SELECT * FROM sync_conflicts WHERE status = 'open'",
      );

      const makeEntityKey = (type: SyncEntityType, id: string) => `${type}:${id}`;
      const protectedSet = new Set<string>();
      for (const row of outboxRows) {
        protectedSet.add(makeEntityKey(row.entity_type, row.entity_id));
      }
      for (const conflict of openConflictRows) {
        protectedSet.add(makeEntityKey(conflict.entity_type, conflict.entity_id));
      }

      for (const cg of snapshot.caregivers) {
        if (protectedSet.has(makeEntityKey('caregiver', cg.id))) {
          continue;
        }
        const deletedAt = normalizeNullableUtcIso(cg.deleted_at);
        if (deletedAt) {
          const del = await db.runAsync('DELETE FROM caregivers WHERE id = ?', [cg.id]);
          if (del.changes > 0) {
            pulledCount += 1;
          }
          const activeCg = await db.getFirstAsync<{ value: string }>(
            "SELECT value FROM household_settings WHERE key = 'active_caregiver_id'",
          );
          if (activeCg?.value === cg.id) {
            await db.runAsync("DELETE FROM household_settings WHERE key = 'active_caregiver_id'");
          }
        } else {
          await db.runAsync(
            `INSERT INTO caregivers (id, display_name, created_at, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               display_name = excluded.display_name,
               updated_at = excluded.updated_at`,
            [
              cg.id.trim(),
              cg.display_name.trim(),
              normalizeUtcIso(cg.created_at),
              normalizeUtcIso(cg.updated_at),
            ],
          );
          pulledCount += 1;
        }
      }

      const activityTypes = await db.getAllAsync<ActivityTypeRow>(
        'SELECT * FROM activity_types ORDER BY default_sort_order ASC',
      );

      for (const child of snapshot.children) {
        if (protectedSet.has(makeEntityKey('child', child.id))) {
          continue;
        }
        const deletedAt = normalizeNullableUtcIso(child.deleted_at);
        if (deletedAt) {
          const del = await db.runAsync('DELETE FROM children WHERE id = ?', [child.id]);
          if (del.changes > 0) {
            pulledCount += 1;
          }
        } else {
          const unit: VolumeUnit = VALID_VOLUME_UNITS.includes(child.preferred_volume_unit)
            ? child.preferred_volume_unit
            : 'ml';
          await db.runAsync(
            `INSERT INTO children (
              id, display_name, birth_date, reporting_timezone,
              preferred_volume_unit, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              display_name = excluded.display_name,
              birth_date = excluded.birth_date,
              reporting_timezone = excluded.reporting_timezone,
              preferred_volume_unit = excluded.preferred_volume_unit,
              updated_at = excluded.updated_at`,
            [
              child.id.trim(),
              child.display_name.trim(),
              child.birth_date?.trim() || null,
              child.reporting_timezone.trim() || 'UTC',
              unit,
              normalizeUtcIso(child.created_at),
              normalizeUtcIso(child.updated_at),
            ],
          );

          for (const act of activityTypes) {
            await db.runAsync(
              `INSERT OR IGNORE INTO child_preferences (
                child_id, activity_code, is_visible, is_pinned, sort_order
              ) VALUES (?, ?, 1, ?, ?)`,
              [child.id.trim(), act.code, act.default_pinned, act.default_sort_order],
            );
          }

          const selectedChild = await db.getFirstAsync<{ value: string }>(
            "SELECT value FROM household_settings WHERE key = 'selected_child_id'",
          );
          if (!selectedChild?.value?.trim()) {
            await upsertSettingInTx(db, 'selected_child_id', child.id.trim());
          }
          pulledCount += 1;
        }
      }

      for (const pref of snapshot.childPreferences) {
        if (protectedSet.has(makeEntityKey('child_preferences', pref.child_id))) {
          continue;
        }
        const childExists = await db.getFirstAsync<{ id: string }>(
          'SELECT id FROM children WHERE id = ?',
          [pref.child_id],
        );
        if (!childExists) continue;

        const nextVisible = pref.is_visible === 1 ? 1 : 0;
        const nextPinned = pref.is_pinned === 1 ? 1 : 0;
        const existingPref = await db.getFirstAsync<ChildPreferenceRow>(
          'SELECT * FROM child_preferences WHERE child_id = ? AND activity_code = ?',
          [pref.child_id, pref.activity_code],
        );
        const prefChanged =
          !existingPref ||
          existingPref.is_visible !== nextVisible ||
          existingPref.is_pinned !== nextPinned ||
          existingPref.sort_order !== pref.sort_order;
        if (!prefChanged) {
          continue;
        }

        await db.runAsync(
          `INSERT INTO child_preferences (
            child_id, activity_code, is_visible, is_pinned, sort_order
          ) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(child_id, activity_code) DO UPDATE SET
            is_visible = excluded.is_visible,
            is_pinned = excluded.is_pinned,
            sort_order = excluded.sort_order`,
          [
            pref.child_id,
            pref.activity_code,
            nextVisible,
            nextPinned,
            pref.sort_order,
          ],
        );
        pulledCount += 1;
      }

      const normalizedEvents = snapshot.events.map((rawEv) =>
        buildRemoteEventBundle(rawEv, segmentsByEvent, volumeByEvent, diaperByEvent),
      );
      normalizedEvents.sort((a, b) =>
        a.event.start_at !== b.event.start_at
          ? a.event.start_at.localeCompare(b.event.start_at)
          : a.event.id.localeCompare(b.event.id),
      );

      for (const remoteBundle of normalizedEvents) {
        const ev = remoteBundle.event;
        if (protectedSet.has(makeEntityKey('event', ev.id))) {
          continue;
        }

        if (remoteBundle.deletedAt) {
          const del = await db.runAsync('DELETE FROM events WHERE id = ?', [ev.id]);
          if (del.changes > 0) {
            pulledCount += 1;
          }
          continue;
        }

        const childExists = await db.getFirstAsync<{ id: string }>(
          'SELECT id FROM children WHERE id = ?',
          [ev.child_id],
        );
        if (!childExists) {
          continue;
        }

        if (ev.status === 'active') {
          const localActive = await db.getFirstAsync<EventRow>(
            `SELECT * FROM events
             WHERE child_id = ? AND activity_code = ? AND status = 'active' AND id != ?
             LIMIT 1`,
            [ev.child_id, ev.activity_code, ev.id],
          );

          if (localActive) {
            const localBundle = await readLocalEventBundle(db, localActive.id);
            if (localBundle) {
              const localIsOlder =
                localActive.start_at < ev.start_at ||
                (localActive.start_at === ev.start_at && localActive.id < ev.id);

              const pairAlreadyOpen = openConflictRows.some((existing) => {
                if (existing.reason !== 'competing_active_timer') return false;
                try {
                  const exLocal = JSON.parse(existing.local_payload_json) as SyncedEventBundle;
                  const exRemote = JSON.parse(existing.remote_payload_json) as SyncedEventBundle;
                  return exLocal.event.id === localActive.id && exRemote.event.id === ev.id;
                } catch {
                  return false;
                }
              });

              const localOutbox = outboxRows.find(
                (r) => r.entity_type === 'event' && r.entity_id === localActive.id,
              );
              const conflictOpId =
                localOutbox?.operation_id ??
                ev.last_operation_id ??
                localActive.last_operation_id ??
                deps.uuid();

              if (localIsOlder) {
                if (!pairAlreadyOpen) {
                  await recordSyncConflict(db, {
                    id: deps.uuid(),
                    entityType: 'event',
                    entityId: ev.id,
                    operationId: conflictOpId,
                    localPayloadJson: JSON.stringify(localBundle),
                    remotePayloadJson: JSON.stringify(remoteBundle),
                    baseRevision: localActive.revision,
                    remoteRevision: ev.revision,
                    reason: 'competing_active_timer',
                    createdAt: nowIso,
                  });
                  conflictCount += 1;
                }
                continue;
              }

              // Remote active timer is older: remove newer local active timer before inserting older remote timer.
              await db.runAsync('DELETE FROM events WHERE id = ?', [localActive.id]);
              if (localOutbox) {
                await markOutboxConflict(db, localOutbox.operation_id, nowIso);
              }
              await applyEventBundleToLocalDb(db, remoteBundle);
              pulledCount += 1;

              if (!pairAlreadyOpen) {
                await recordSyncConflict(db, {
                  id: deps.uuid(),
                  entityType: 'event',
                  entityId: localActive.id,
                  operationId: conflictOpId,
                  localPayloadJson: JSON.stringify(localBundle),
                  remotePayloadJson: JSON.stringify(remoteBundle),
                  baseRevision: localOutbox?.base_revision ?? null,
                  remoteRevision: ev.revision,
                  reason: 'competing_active_timer',
                  createdAt: nowIso,
                });
                conflictCount += 1;
              }
              continue;
            }
          }
        }

        await applyEventBundleToLocalDb(db, remoteBundle);
        pulledCount += 1;
      }

      await upsertSettingInTx(db, 'sync_cursor_at', fetchedAt);
      await upsertSettingInTx(db, 'last_sync_at', nowIso);
      await upsertSettingInTx(db, 'sync_household_id', hid);
      });
      if (pulledCount > 0 || conflictCount > 0) {
        writeQueue.notifyChange();
      }
    },
    { notify: false },
  );

  return {
    pulledCount,
    conflictCount,
    cursorAt: fetchedAt,
  };
}

export async function getSyncStatusSummary(db: SqliteExecutor): Promise<SyncStatusSummary> {
  const [pendingCount, openConflictCount, lastSyncRow] = await Promise.all([
    countPendingOutbox(db),
    countOpenConflicts(db),
    db.getFirstAsync<{ value: string }>(
      "SELECT value FROM household_settings WHERE key = 'last_sync_at'",
    ),
  ]);

  return {
    pendingCount,
    openConflictCount,
    lastSyncAt: lastSyncRow?.value?.trim() || null,
  };
}

const activeFullSyncByDb = new WeakMap<SqliteExecutor, Promise<FullSyncResult>>();

export async function runFullSync(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  gateway: SyncRemoteGateway,
  householdId: string,
  deps: DomainDeps = defaultDomainDeps,
  options?: SyncRunOptions,
): Promise<FullSyncResult> {
  const existingRun = activeFullSyncByDb.get(db);
  if (existingRun) {
    return await existingRun;
  }

  const runPromise = (async (): Promise<FullSyncResult> => {
    const hid = assertHouseholdId(householdId);
    const pushRes = await pushPendingOutbox(db, writeQueue, gateway, hid, deps, options);

    let pulledCount = 0;
    if (!pushRes.abortedByError) {
      const pullRes = await pullRemoteChanges(db, writeQueue, gateway, hid, deps, options);
      pulledCount = pullRes.pulledCount;
    } else if (!pushRes.isNetworkError) {
      try {
        const pullRes = await pullRemoteChanges(db, writeQueue, gateway, hid, deps, options);
        pulledCount = pullRes.pulledCount;
      } catch (pullErr) {
        logDevSyncWarning(
          'pullRemoteChanges falhou após erro no push:',
          extractDetailedErrorMessage(pullErr) ?? pullErr,
        );
        pulledCount = 0;
      }
    }

    const summary = await getSyncStatusSummary(db);
    return {
      pushedCount: pushRes.pushedCount,
      pulledCount,
      conflictCount: summary.openConflictCount,
      pendingCount: summary.pendingCount,
      lastSyncAt: summary.lastSyncAt,
      abortedByError: pushRes.abortedByError,
      lastError: pushRes.lastError,
      isNetworkError: pushRes.isNetworkError,
    };
  })();

  activeFullSyncByDb.set(db, runPromise);
  try {
    return await runPromise;
  } finally {
    if (activeFullSyncByDb.get(db) === runPromise) {
      activeFullSyncByDb.delete(db);
    }
  }
}

export async function resolveEventConflict(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  gateway: SyncRemoteGateway,
  householdId: string,
  conflictId: string,
  choice: 'keep_local' | 'keep_remote',
  deps: DomainDeps = defaultDomainDeps,
  options?: SyncRunOptions,
): Promise<void> {
  const hid = assertHouseholdId(householdId);
  const timeoutMs =
    options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_SYNC_TIMEOUT_MS;
  const timedGateway = wrapGatewayWithTimeout(gateway, timeoutMs);
  const conflict = await db.getFirstAsync<SyncConflictRow>(
    'SELECT * FROM sync_conflicts WHERE id = ?',
    [conflictId],
  );
  if (!conflict) {
    throw new NotFoundError('CONFLICT_NOT_FOUND', 'Conflito de sincronização não encontrado.');
  }
  if (conflict.status === 'resolved') {
    return;
  }

  const localBundle = parseEventBundleJson(conflict.local_payload_json);
  const remoteBundle = parseEventBundleJson(conflict.remote_payload_json);
  const nowIso = deps.clock().toISOString();

  if (choice === 'keep_remote') {
    await writeQueue.enqueue(async () => {
      await db.withTransactionAsync(async () => {
        if (localBundle.event.id !== remoteBundle.event.id) {
          await db.runAsync('DELETE FROM events WHERE id = ?', [localBundle.event.id]);
        }
        if (remoteBundle.event.status === 'active' && !remoteBundle.deletedAt) {
          await db.runAsync(
            `DELETE FROM events
             WHERE child_id = ? AND activity_code = ? AND status = 'active' AND id != ?`,
            [remoteBundle.event.child_id, remoteBundle.event.activity_code, remoteBundle.event.id],
          );
        }
        await applyEventBundleToLocalDb(db, remoteBundle);
        await markOutboxDone(db, conflict.operation_id);
        await db.runAsync(
          "DELETE FROM sync_outbox WHERE entity_type = 'event' AND entity_id = ?",
          [localBundle.event.id],
        );
        await markConflictResolved(db, conflict.id, nowIso);
      });
    });
    return;
  }

  const matchingOutbox = await db.getFirstAsync<SyncOutboxRow>(
    'SELECT * FROM sync_outbox WHERE operation_id = ?',
    [conflict.operation_id],
  );
  const localAction = matchingOutbox?.action ?? 'upsert';
  const forceOperationId = deps.uuid();

  try {
    const pushResult = await pushEventWithDependencyRecovery(db, timedGateway, hid, {
      operationId: forceOperationId,
      action: localAction,
      baseRevision: conflict.remote_revision,
      force: true,
      event: localBundle.event,
      segments: localBundle.segments,
      volume: localBundle.volume,
      diaper: localBundle.diaper,
    });

    const confirmedRevision =
      pushResult.status === 'applied' || pushResult.status === 'duplicate'
        ? pushResult.revision
        : conflict.remote_revision + 1;

    await writeQueue.enqueue(async () => {
      await db.withTransactionAsync(async () => {
        if (localAction === 'delete') {
          await db.runAsync('DELETE FROM events WHERE id = ?', [localBundle.event.id]);
        } else {
          if (localBundle.event.id !== remoteBundle.event.id) {
            await db.runAsync('DELETE FROM events WHERE id = ?', [remoteBundle.event.id]);
          }
          if (localBundle.event.status === 'active') {
            await db.runAsync(
              `DELETE FROM events
               WHERE child_id = ? AND activity_code = ? AND status = 'active' AND id != ?`,
              [localBundle.event.child_id, localBundle.event.activity_code, localBundle.event.id],
            );
          }
          await applyEventBundleToLocalDb(db, {
            ...localBundle,
            event: {
              ...localBundle.event,
              revision: confirmedRevision,
              last_operation_id: forceOperationId,
              updated_at: nowIso,
            },
          });
        }
        await markOutboxDone(db, conflict.operation_id);
        await db.runAsync(
          "DELETE FROM sync_outbox WHERE entity_type = 'event' AND entity_id = ?",
          [localBundle.event.id],
        );
        await markConflictResolved(db, conflict.id, nowIso);
      });
    });
  } catch (err) {
    if (!isNetworkAuthError(err)) {
      throw err;
    }

    await writeQueue.enqueue(async () => {
      await db.withTransactionAsync(async () => {
        if (localAction === 'delete') {
          await db.runAsync('DELETE FROM events WHERE id = ?', [localBundle.event.id]);
        } else {
          if (localBundle.event.id !== remoteBundle.event.id) {
            await db.runAsync('DELETE FROM events WHERE id = ?', [remoteBundle.event.id]);
          }
          if (localBundle.event.status === 'active') {
            await db.runAsync(
              `DELETE FROM events
               WHERE child_id = ? AND activity_code = ? AND status = 'active' AND id != ?`,
              [localBundle.event.child_id, localBundle.event.activity_code, localBundle.event.id],
            );
          }
          await applyEventBundleToLocalDb(db, localBundle);
        }

        await markOutboxDone(db, conflict.operation_id);
        await enqueueOutboxEntry(db, {
          operationId: forceOperationId,
          entityType: 'event',
          entityId: localBundle.event.id,
          action: localAction,
          baseRevision: conflict.remote_revision,
          payloadJson: JSON.stringify({
            ...localBundle,
            forcePush: true,
          }),
          nowIso,
        });
        await markConflictResolved(db, conflict.id, nowIso);
      });
    });
  }
}

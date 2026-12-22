import type {
  ActivityCode,
  DiaperEntryRow,
  EventRow,
  NursingSegmentRow,
  NursingSide,
  SqliteExecutor,
  VolumeEntryRow,
  VolumeUnit,
} from '@/db/types';
import type { WriteQueue } from '@/db/writeQueue';
import { defaultDomainDeps, type DomainDeps } from '@/features/common/clock';
import { ConflictError, NotFoundError, ValidationError } from '@/features/common/errors';
import { enqueueOutboxEntry } from '@/features/sync/outboxRepository';
import type { SyncedEventBundle } from '@/features/sync/syncTypes';
import { toCanonicalMl } from '@/features/units/volume';

export interface NursingSessionResult {
  event: EventRow;
  segments: NursingSegmentRow[];
}

export interface FullEventDetail {
  event: EventRow;
  segments: NursingSegmentRow[];
  volume: VolumeEntryRow | null;
  diaper: DiaperEntryRow | null;
}

async function getChildTimezoneOrThrow(db: SqliteExecutor, childId: string): Promise<string> {
  const child = await db.getFirstAsync<{ reporting_timezone: string }>(
    'SELECT reporting_timezone FROM children WHERE id = ?',
    [childId],
  );
  if (!child) {
    throw new NotFoundError('CHILD_NOT_FOUND', 'Criança não encontrada.');
  }
  return child.reporting_timezone;
}

function assertValidIso(iso: string, field: string): void {
  if (!Number.isFinite(Date.parse(iso))) {
    throw new ValidationError('INVALID_TIMESTAMP', 'Data ou hora inválida.', field);
  }
}

function assertEndNotBeforeStart(startIso: string, endIso: string, field = 'endAt'): void {
  if (Date.parse(endIso) < Date.parse(startIso)) {
    throw new ValidationError(
      'END_BEFORE_START',
      'O término não pode ser anterior ao início.',
      field,
    );
  }
}

function serializeEventBundle(bundle: SyncedEventBundle): string {
  return JSON.stringify(bundle);
}

export async function startSleep(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    caregiverId?: string | null;
    startAt?: string;
    note?: string | null;
    eventId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<EventRow> {
  const nowIso = deps.clock().toISOString();
  const startAt = input.startAt ?? nowIso;
  assertValidIso(startAt, 'startAt');

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const tz = await getChildTimezoneOrThrow(db, input.childId);

      // Idempotent: if sleep is already active for this child, return existing active timer.
      const existing = await db.getFirstAsync<EventRow>(
        "SELECT * FROM events WHERE child_id = ? AND activity_code = 'sleep' AND status = 'active'",
        [input.childId],
      );
      if (existing) {
        return existing;
      }

      const id = input.eventId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();
      await db.runAsync(
        `INSERT INTO events (
          id, child_id, caregiver_id, activity_code, start_at, end_at, status,
          recorded_timezone, note, revision, last_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'sleep', ?, NULL, 'active', ?, ?, 1, ?, ?, ?)`,
        [
          id,
          input.childId,
          input.caregiverId?.trim() || null,
          startAt,
          tz,
          input.note?.trim() || null,
          opId,
          nowIso,
          nowIso,
        ],
      );

      const created = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [id]);
      if (!created) throw new Error('Não foi possível carregar o registro de sono.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: serializeEventBundle({
          event: created,
          segments: [],
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return created;
    });
  });
}

export async function stopSleep(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    eventId: string;
    endAt?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<EventRow> {
  const nowIso = deps.clock().toISOString();
  const endAt = input.endAt ?? nowIso;
  assertValidIso(endAt, 'endAt');

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const existing = await db.getFirstAsync<EventRow>(
        "SELECT * FROM events WHERE id = ? AND child_id = ? AND activity_code = 'sleep'",
        [input.eventId, input.childId],
      );
      if (!existing) {
        throw new NotFoundError('EVENT_NOT_FOUND', 'Registro de sono não encontrado para esta criança.');
      }
      // Idempotent on repeated tap.
      if (existing.status === 'completed') {
        return existing;
      }

      assertEndNotBeforeStart(existing.start_at, endAt);
      const previousRevision = existing.revision;
      const opId = input.operationId ?? deps.uuid();

      await db.runAsync(
        `UPDATE events
         SET end_at = ?, status = 'completed', revision = revision + 1, last_operation_id = ?, updated_at = ?
         WHERE id = ? AND child_id = ?`,
        [endAt, opId, nowIso, input.eventId, input.childId],
      );

      const updated = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        input.eventId,
      ]);
      if (!updated) throw new NotFoundError('EVENT_NOT_FOUND', 'Registro de sono não encontrado.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: updated.id,
        action: 'upsert',
        baseRevision: previousRevision,
        payloadJson: serializeEventBundle({
          event: updated,
          segments: [],
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return updated;
    });
  });
}

export async function startNursing(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    side: NursingSide;
    caregiverId?: string | null;
    startAt?: string;
    note?: string | null;
    eventId?: string;
    segmentId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<NursingSessionResult> {
  const nowIso = deps.clock().toISOString();
  const startAt = input.startAt ?? nowIso;
  assertValidIso(startAt, 'startAt');

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const tz = await getChildTimezoneOrThrow(db, input.childId);

      const existing = await db.getFirstAsync<EventRow>(
        "SELECT * FROM events WHERE child_id = ? AND activity_code = 'nursing' AND status = 'active'",
        [input.childId],
      );
      if (existing) {
        const segments = await db.getAllAsync<NursingSegmentRow>(
          'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
          [existing.id],
        );
        return { event: existing, segments };
      }

      const eventId = input.eventId ?? deps.uuid();
      const segmentId = input.segmentId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();

      await db.runAsync(
        `INSERT INTO events (
          id, child_id, caregiver_id, activity_code, start_at, end_at, status,
          recorded_timezone, note, revision, last_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'nursing', ?, NULL, 'active', ?, ?, 1, ?, ?, ?)`,
        [
          eventId,
          input.childId,
          input.caregiverId?.trim() || null,
          startAt,
          tz,
          input.note?.trim() || null,
          opId,
          nowIso,
          nowIso,
        ],
      );

      await db.runAsync(
        `INSERT INTO nursing_segments (id, event_id, side, segment_index, start_at, end_at)
         VALUES (?, ?, ?, 0, ?, NULL)`,
        [segmentId, eventId, input.side, startAt],
      );

      const event = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      const segments = await db.getAllAsync<NursingSegmentRow>(
        'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
        [eventId],
      );
      if (!event) throw new Error('Não foi possível carregar a mamada iniciada.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: event.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: serializeEventBundle({
          event,
          segments,
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return { event, segments };
    });
  });
}

export async function switchNursingSide(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    eventId: string;
    currentSegmentId: string;
    transitionAt?: string;
    nextSegmentId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<NursingSessionResult> {
  const nowIso = deps.clock().toISOString();
  const transitionAt = input.transitionAt ?? nowIso;
  assertValidIso(transitionAt, 'transitionAt');

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const event = await db.getFirstAsync<EventRow>(
        "SELECT * FROM events WHERE id = ? AND child_id = ? AND activity_code = 'nursing'",
        [input.eventId, input.childId],
      );
      if (!event) {
        throw new NotFoundError('EVENT_NOT_FOUND', 'Mamada não encontrada para esta criança.');
      }

      const segments = await db.getAllAsync<NursingSegmentRow>(
        'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
        [input.eventId],
      );

      // Idempotent retry check: same operation already committed.
      if (input.operationId && event.last_operation_id === input.operationId) {
        return { event, segments };
      }

      if (event.status !== 'active') {
        throw new ConflictError('EVENT_ALREADY_COMPLETED', 'Esta mamada já foi encerrada.');
      }

      const openSegment = segments.find((s) => s.end_at === null);
      if (!openSegment) {
        throw new ConflictError('NO_OPEN_SEGMENT', 'Não há uma mamada em andamento.');
      }

      if (openSegment.id !== input.currentSegmentId) {
        const targetSeg = segments.find((s) => s.id === input.currentSegmentId);
        if (
          targetSeg &&
          targetSeg.end_at !== null &&
          openSegment.segment_index === targetSeg.segment_index + 1 &&
          openSegment.side !== targetSeg.side
        ) {
          return { event, segments };
        }
        throw new ConflictError(
          'STALE_SEGMENT',
          'O lado da mamada já foi alterado. Confira o lado atual.',
        );
      }

      assertEndNotBeforeStart(openSegment.start_at, transitionAt, 'transitionAt');

      const previousRevision = event.revision;
      const nextSide: NursingSide = openSegment.side === 'left' ? 'right' : 'left';
      const nextSegmentId = input.nextSegmentId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();

      await db.runAsync('UPDATE nursing_segments SET end_at = ? WHERE id = ?', [
        transitionAt,
        openSegment.id,
      ]);

      await db.runAsync(
        `INSERT INTO nursing_segments (id, event_id, side, segment_index, start_at, end_at)
         VALUES (?, ?, ?, ?, ?, NULL)`,
        [nextSegmentId, input.eventId, nextSide, openSegment.segment_index + 1, transitionAt],
      );

      await db.runAsync(
        `UPDATE events
         SET revision = revision + 1, last_operation_id = ?, updated_at = ?
         WHERE id = ? AND child_id = ?`,
        [opId, nowIso, input.eventId, input.childId],
      );

      const updatedEvent = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        input.eventId,
      ]);
      const updatedSegments = await db.getAllAsync<NursingSegmentRow>(
        'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
        [input.eventId],
      );
      if (!updatedEvent) throw new Error('Não foi possível carregar a mamada atualizada.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: updatedEvent.id,
        action: 'upsert',
        baseRevision: previousRevision,
        payloadJson: serializeEventBundle({
          event: updatedEvent,
          segments: updatedSegments,
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return { event: updatedEvent, segments: updatedSegments };
    });
  });
}

export async function stopNursing(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    eventId: string;
    endAt?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<NursingSessionResult> {
  const nowIso = deps.clock().toISOString();
  const endAt = input.endAt ?? nowIso;
  assertValidIso(endAt, 'endAt');

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const event = await db.getFirstAsync<EventRow>(
        "SELECT * FROM events WHERE id = ? AND child_id = ? AND activity_code = 'nursing'",
        [input.eventId, input.childId],
      );
      if (!event) {
        throw new NotFoundError('EVENT_NOT_FOUND', 'Mamada não encontrada para esta criança.');
      }

      const segments = await db.getAllAsync<NursingSegmentRow>(
        'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
        [input.eventId],
      );

      if (event.status === 'completed') {
        return { event, segments };
      }

      assertEndNotBeforeStart(event.start_at, endAt);
      const openSegment = segments.find((s) => s.end_at === null);
      if (openSegment) {
        assertEndNotBeforeStart(openSegment.start_at, endAt);
        await db.runAsync('UPDATE nursing_segments SET end_at = ? WHERE id = ?', [
          endAt,
          openSegment.id,
        ]);
      }

      const previousRevision = event.revision;
      const opId = input.operationId ?? deps.uuid();
      await db.runAsync(
        `UPDATE events
         SET end_at = ?, status = 'completed', revision = revision + 1, last_operation_id = ?, updated_at = ?
         WHERE id = ? AND child_id = ?`,
        [endAt, opId, nowIso, input.eventId, input.childId],
      );

      const updatedEvent = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        input.eventId,
      ]);
      const updatedSegments = await db.getAllAsync<NursingSegmentRow>(
        'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
        [input.eventId],
      );
      if (!updatedEvent) throw new Error('Não foi possível carregar a mamada encerrada.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: updatedEvent.id,
        action: 'upsert',
        baseRevision: previousRevision,
        payloadJson: serializeEventBundle({
          event: updatedEvent,
          segments: updatedSegments,
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return { event: updatedEvent, segments: updatedSegments };
    });
  });
}

export async function logRetrospectiveNursing(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    caregiverId?: string | null;
    startAt: string;
    leftMinutes: number;
    rightMinutes: number;
    firstSide: NursingSide;
    note?: string | null;
    eventId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<NursingSessionResult> {
  assertValidIso(input.startAt, 'startAt');
  const leftMs = Math.max(0, Math.round(input.leftMinutes * 60_000));
  const rightMs = Math.max(0, Math.round(input.rightMinutes * 60_000));
  if (leftMs + rightMs <= 0) {
    throw new ValidationError(
      'DURATION_REQUIRED',
      'Informe pelo menos 1 minuto em um dos lados.',
      'leftMinutes',
    );
  }

  const nowIso = deps.clock().toISOString();
  const startMs = Date.parse(input.startAt);
  const endAt = new Date(startMs + leftMs + rightMs).toISOString();

  const orderedSides: Array<{ side: NursingSide; durationMs: number }> =
    input.firstSide === 'left'
      ? [
          { side: 'left', durationMs: leftMs },
          { side: 'right', durationMs: rightMs },
        ]
      : [
          { side: 'right', durationMs: rightMs },
          { side: 'left', durationMs: leftMs },
        ];

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const tz = await getChildTimezoneOrThrow(db, input.childId);
      const eventId = input.eventId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();

      const existing = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (existing && existing.last_operation_id === opId) {
        const segs = await db.getAllAsync<NursingSegmentRow>(
          'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
          [eventId],
        );
        return { event: existing, segments: segs };
      }

      await db.runAsync(
        `INSERT INTO events (
          id, child_id, caregiver_id, activity_code, start_at, end_at, status,
          recorded_timezone, note, revision, last_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'nursing', ?, ?, 'completed', ?, ?, 1, ?, ?, ?)`,
        [
          eventId,
          input.childId,
          input.caregiverId?.trim() || null,
          input.startAt,
          endAt,
          tz,
          input.note?.trim() || null,
          opId,
          nowIso,
          nowIso,
        ],
      );

      let cursorMs = startMs;
      let idx = 0;
      for (const item of orderedSides) {
        if (item.durationMs <= 0) continue;
        const segStart = new Date(cursorMs).toISOString();
        const segEnd = new Date(cursorMs + item.durationMs).toISOString();
        await db.runAsync(
          `INSERT INTO nursing_segments (id, event_id, side, segment_index, start_at, end_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [deps.uuid(), eventId, item.side, idx, segStart, segEnd],
        );
        cursorMs += item.durationMs;
        idx += 1;
      }

      const event = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      const segments = await db.getAllAsync<NursingSegmentRow>(
        'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
        [eventId],
      );
      if (!event) throw new Error('Não foi possível carregar o registro da mamada.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: event.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: serializeEventBundle({
          event,
          segments,
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return { event, segments };
    });
  });
}

export async function logVolumeEvent(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    activityCode: 'bottle' | 'pumping';
    amount: number;
    unit: VolumeUnit;
    startAt?: string;
    caregiverId?: string | null;
    note?: string | null;
    eventId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<EventRow> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new ValidationError('INVALID_AMOUNT', 'Informe um volume maior que zero.', 'amount');
  }
  const nowIso = deps.clock().toISOString();
  const startAt = input.startAt ?? nowIso;
  assertValidIso(startAt, 'startAt');
  const amountMl = toCanonicalMl(input.amount, input.unit);

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const tz = await getChildTimezoneOrThrow(db, input.childId);
      const eventId = input.eventId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();

      const existing = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (existing && existing.last_operation_id === opId) {
        return existing;
      }

      await db.runAsync(
        `INSERT INTO events (
          id, child_id, caregiver_id, activity_code, start_at, end_at, status,
          recorded_timezone, note, revision, last_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, NULL, 'completed', ?, ?, 1, ?, ?, ?)`,
        [
          eventId,
          input.childId,
          input.caregiverId?.trim() || null,
          input.activityCode,
          startAt,
          tz,
          input.note?.trim() || null,
          opId,
          nowIso,
          nowIso,
        ],
      );

      await db.runAsync(
        `INSERT INTO volume_entries (event_id, amount_ml, entered_amount, entered_unit)
         VALUES (?, ?, ?, ?)`,
        [eventId, amountMl, input.amount, input.unit],
      );

      const created = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (!created) throw new Error('Não foi possível carregar o registro de volume.');
      const volume = await db.getFirstAsync<VolumeEntryRow>(
        'SELECT * FROM volume_entries WHERE event_id = ?',
        [eventId],
      );
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: serializeEventBundle({
          event: created,
          segments: [],
          volume,
          diaper: null,
        }),
        nowIso,
      });
      return created;
    });
  });
}

export async function logDiaper(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    type: 'wet' | 'dirty' | 'both';
    startAt?: string;
    caregiverId?: string | null;
    note?: string | null;
    eventId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<EventRow> {
  const nowIso = deps.clock().toISOString();
  const startAt = input.startAt ?? nowIso;
  assertValidIso(startAt, 'startAt');

  const isWet = input.type === 'wet' || input.type === 'both' ? 1 : 0;
  const isDirty = input.type === 'dirty' || input.type === 'both' ? 1 : 0;

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const tz = await getChildTimezoneOrThrow(db, input.childId);
      const eventId = input.eventId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();

      const existing = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (existing && existing.last_operation_id === opId) {
        return existing;
      }

      await db.runAsync(
        `INSERT INTO events (
          id, child_id, caregiver_id, activity_code, start_at, end_at, status,
          recorded_timezone, note, revision, last_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'diaper', ?, NULL, 'completed', ?, ?, 1, ?, ?, ?)`,
        [
          eventId,
          input.childId,
          input.caregiverId?.trim() || null,
          startAt,
          tz,
          input.note?.trim() || null,
          opId,
          nowIso,
          nowIso,
        ],
      );

      await db.runAsync(
        'INSERT INTO diaper_entries (event_id, is_wet, is_dirty) VALUES (?, ?, ?)',
        [eventId, isWet, isDirty],
      );

      const created = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (!created) throw new Error('Não foi possível carregar o registro da fralda.');
      const diaper = await db.getFirstAsync<DiaperEntryRow>(
        'SELECT * FROM diaper_entries WHERE event_id = ?',
        [eventId],
      );
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: serializeEventBundle({
          event: created,
          segments: [],
          volume: null,
          diaper,
        }),
        nowIso,
      });
      return created;
    });
  });
}

export async function logSleepRetrospective(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    startAt: string;
    endAt: string;
    caregiverId?: string | null;
    note?: string | null;
    eventId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<EventRow> {
  assertValidIso(input.startAt, 'startAt');
  assertValidIso(input.endAt, 'endAt');
  assertEndNotBeforeStart(input.startAt, input.endAt);
  const nowIso = deps.clock().toISOString();

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const tz = await getChildTimezoneOrThrow(db, input.childId);
      const eventId = input.eventId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();

      const existing = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (existing && existing.last_operation_id === opId) {
        return existing;
      }

      await db.runAsync(
        `INSERT INTO events (
          id, child_id, caregiver_id, activity_code, start_at, end_at, status,
          recorded_timezone, note, revision, last_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'sleep', ?, ?, 'completed', ?, ?, 1, ?, ?, ?)`,
        [
          eventId,
          input.childId,
          input.caregiverId?.trim() || null,
          input.startAt,
          input.endAt,
          tz,
          input.note?.trim() || null,
          opId,
          nowIso,
          nowIso,
        ],
      );

      const created = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (!created) throw new Error('Não foi possível carregar o registro do sono.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: serializeEventBundle({
          event: created,
          segments: [],
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return created;
    });
  });
}

export async function logNote(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    note: string;
    startAt?: string;
    caregiverId?: string | null;
    eventId?: string;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<EventRow> {
  const trimmed = input.note.trim();
  if (!trimmed) {
    throw new ValidationError('NOTE_REQUIRED', 'Escreva uma anotação antes de salvar.', 'note');
  }
  const nowIso = deps.clock().toISOString();
  const startAt = input.startAt ?? nowIso;
  assertValidIso(startAt, 'startAt');

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const tz = await getChildTimezoneOrThrow(db, input.childId);
      const eventId = input.eventId ?? deps.uuid();
      const opId = input.operationId ?? deps.uuid();

      const existing = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (existing && existing.last_operation_id === opId) {
        return existing;
      }

      await db.runAsync(
        `INSERT INTO events (
          id, child_id, caregiver_id, activity_code, start_at, end_at, status,
          recorded_timezone, note, revision, last_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'note', ?, NULL, 'completed', ?, ?, 1, ?, ?, ?)`,
        [
          eventId,
          input.childId,
          input.caregiverId?.trim() || null,
          startAt,
          tz,
          trimmed,
          opId,
          nowIso,
          nowIso,
        ],
      );

      const created = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        eventId,
      ]);
      if (!created) throw new Error('Não foi possível carregar a anotação.');
      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: serializeEventBundle({
          event: created,
          segments: [],
          volume: null,
          diaper: null,
        }),
        nowIso,
      });
      return created;
    });
  });
}

export interface UpdateEventPatch {
  startAt?: string;
  endAt?: string | null;
  caregiverId?: string | null;
  note?: string | null;
  volume?: { amount: number; unit: VolumeUnit };
  diaperType?: 'wet' | 'dirty' | 'both';
  nursingSegments?: Array<{ side: NursingSide; minutes: number }>;
}

export async function updateEvent(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    eventId: string;
    expectedRevision: number;
    patch: UpdateEventPatch;
    operationId?: string;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<FullEventDetail> {
  const nowIso = deps.clock().toISOString();
  const opId = input.operationId ?? deps.uuid();

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const existing = await db.getFirstAsync<EventRow>(
        'SELECT * FROM events WHERE id = ? AND child_id = ?',
        [input.eventId, input.childId],
      );
      if (!existing) {
        throw new NotFoundError('EVENT_NOT_FOUND', 'Registro não encontrado para esta criança.');
      }
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictError(
          'REVISION_CONFLICT',
          'Este registro foi alterado. Recarregue e tente novamente.',
        );
      }

      const startAt = input.patch.startAt ?? existing.start_at;
      assertValidIso(startAt, 'startAt');

      let endAt = input.patch.endAt !== undefined ? input.patch.endAt : existing.end_at;
      if (existing.activity_code === 'nursing') {
        const segments = input.patch.nursingSegments;
        if (segments) {
          const totalMs = segments.reduce((sum, seg) => sum + Math.round(seg.minutes * 60_000), 0);
          if (segments.some((seg) => seg.minutes < 0) || !Number.isFinite(totalMs) || totalMs <= 0) {
            throw new ValidationError('DURATION_REQUIRED', 'Informe uma duração válida para a mamada.', 'nursingSegments');
          }
          endAt = new Date(Date.parse(startAt) + totalMs).toISOString();
        } else if (startAt !== existing.start_at) {
          // Moving a feed preserves every side switch and the running segment, if any.
          const delta = Date.parse(startAt) - Date.parse(existing.start_at);
          const shift = (iso: string) => new Date(Date.parse(iso) + delta).toISOString();
          endAt = existing.end_at ? shift(existing.end_at) : null;
          const rows = await db.getAllAsync<NursingSegmentRow>(
            'SELECT * FROM nursing_segments WHERE event_id = ?', [existing.id],
          );
          for (const seg of rows) {
            await db.runAsync(
              'UPDATE nursing_segments SET start_at = ?, end_at = ? WHERE id = ?',
              [shift(seg.start_at), seg.end_at ? shift(seg.end_at) : null, seg.id],
            );
          }
        }
      }
      if (endAt !== null) {
        assertValidIso(endAt, 'endAt');
        assertEndNotBeforeStart(startAt, endAt);
      }

      if (input.patch.volume) {
        if (!Number.isFinite(input.patch.volume.amount) || input.patch.volume.amount <= 0) {
          throw new ValidationError(
            'INVALID_AMOUNT',
            'Informe um volume maior que zero.',
            'amount',
          );
        }
      }

      const caregiverId =
        input.patch.caregiverId !== undefined
          ? input.patch.caregiverId?.trim() || null
          : existing.caregiver_id;
      const note =
        input.patch.note !== undefined ? input.patch.note?.trim() || null : existing.note;

      const status =
        existing.activity_code === 'sleep' || existing.activity_code === 'nursing'
          ? endAt === null
            ? 'active'
            : 'completed'
          : 'completed';

      const res = await db.runAsync(
        `UPDATE events
         SET start_at = ?, end_at = ?, status = ?, caregiver_id = ?, note = ?,
             revision = revision + 1, last_operation_id = ?, updated_at = ?
         WHERE id = ? AND child_id = ? AND revision = ?`,
        [
          startAt,
          endAt,
          status,
          caregiverId,
          note,
          opId,
          nowIso,
          input.eventId,
          input.childId,
          input.expectedRevision,
        ],
      );

      if (res.changes === 0) {
        throw new ConflictError(
          'REVISION_CONFLICT',
          'Este registro foi alterado. Recarregue e tente novamente.',
        );
      }

      if (
        (existing.activity_code === 'bottle' || existing.activity_code === 'pumping') &&
        input.patch.volume
      ) {
        const amountMl = toCanonicalMl(input.patch.volume.amount, input.patch.volume.unit);
        await db.runAsync(
          `INSERT INTO volume_entries (event_id, amount_ml, entered_amount, entered_unit)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(event_id) DO UPDATE SET
             amount_ml = excluded.amount_ml,
             entered_amount = excluded.entered_amount,
             entered_unit = excluded.entered_unit`,
          [input.eventId, amountMl, input.patch.volume.amount, input.patch.volume.unit],
        );
      }

      if (existing.activity_code === 'diaper' && input.patch.diaperType) {
        const isWet = input.patch.diaperType === 'wet' || input.patch.diaperType === 'both' ? 1 : 0;
        const isDirty =
          input.patch.diaperType === 'dirty' || input.patch.diaperType === 'both' ? 1 : 0;
        await db.runAsync(
          `INSERT INTO diaper_entries (event_id, is_wet, is_dirty)
           VALUES (?, ?, ?)
           ON CONFLICT(event_id) DO UPDATE SET
             is_wet = excluded.is_wet,
             is_dirty = excluded.is_dirty`,
          [input.eventId, isWet, isDirty],
        );
      }

      if (existing.activity_code === 'nursing' && input.patch.nursingSegments) {
        await db.runAsync('DELETE FROM nursing_segments WHERE event_id = ?', [input.eventId]);
        let cursorMs = Date.parse(startAt);
        let idx = 0;
        for (const seg of input.patch.nursingSegments) {
          const durMs = Math.round(seg.minutes * 60_000);
          if (durMs <= 0) continue;
          const segStart = new Date(cursorMs).toISOString();
          const segEnd = new Date(cursorMs + durMs).toISOString();
          await db.runAsync(
            `INSERT INTO nursing_segments (id, event_id, side, segment_index, start_at, end_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [deps.uuid(), input.eventId, seg.side, idx, segStart, segEnd],
          );
          cursorMs += durMs;
          idx += 1;
        }
      }

      const updated = await db.getFirstAsync<EventRow>('SELECT * FROM events WHERE id = ?', [
        input.eventId,
      ]);
      if (!updated) throw new NotFoundError('EVENT_NOT_FOUND', 'Não foi possível encontrar o registro após a atualização.');

      const segments = await db.getAllAsync<NursingSegmentRow>(
        'SELECT * FROM nursing_segments WHERE event_id = ? ORDER BY segment_index ASC',
        [input.eventId],
      );
      const volume = await db.getFirstAsync<VolumeEntryRow>(
        'SELECT * FROM volume_entries WHERE event_id = ?',
        [input.eventId],
      );
      const diaper = await db.getFirstAsync<DiaperEntryRow>(
        'SELECT * FROM diaper_entries WHERE event_id = ?',
        [input.eventId],
      );

      await enqueueOutboxEntry(db, {
        operationId: opId,
        entityType: 'event',
        entityId: updated.id,
        action: 'upsert',
        baseRevision: existing.revision,
        payloadJson: serializeEventBundle({
          event: updated,
          segments,
          volume,
          diaper,
        }),
        nowIso,
      });

      return { event: updated, segments, volume, diaper };
    });
  });
}

export async function deleteEvent(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: { childId: string; eventId: string; operationId?: string },
  deps: DomainDeps = defaultDomainDeps,
): Promise<boolean> {
  const nowIso = deps.clock().toISOString();
  const opId = input.operationId ?? deps.uuid();

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const existing = await db.getFirstAsync<EventRow>(
        'SELECT * FROM events WHERE id = ? AND child_id = ?',
        [input.eventId, input.childId],
      );
      if (!existing) {
        return false;
      }

      const res = await db.runAsync('DELETE FROM events WHERE id = ? AND child_id = ?', [
        input.eventId,
        input.childId,
      ]);
      if (res.changes > 0) {
        await enqueueOutboxEntry(db, {
          operationId: opId,
          entityType: 'event',
          entityId: existing.id,
          action: 'delete',
          baseRevision: existing.revision,
          payloadJson: serializeEventBundle({
            event: existing,
            segments: [],
            volume: null,
            diaper: null,
          }),
          nowIso,
        });
      }
      return res.changes > 0;
    });
  });
}

export function computeNursingDurations(
  segments: NursingSegmentRow[],
  nowIso: string,
): {
  totalMs: number;
  leftMs: number;
  rightMs: number;
  lastSide: NursingSide | null;
  openSegment: NursingSegmentRow | null;
} {
  let leftMs = 0;
  let rightMs = 0;
  let lastSide: NursingSide | null = null;
  let openSegment: NursingSegmentRow | null = null;
  const nowMs = Date.parse(nowIso);

  for (const seg of segments) {
    const startMs = Date.parse(seg.start_at);
    const endMs = seg.end_at ? Date.parse(seg.end_at) : nowMs;
    const dur = Math.max(0, endMs - startMs);
    if (seg.side === 'left') leftMs += dur;
    else rightMs += dur;
    lastSide = seg.side;
    if (seg.end_at === null) {
      openSegment = seg;
    }
  }

  return {
    totalMs: leftMs + rightMs,
    leftMs,
    rightMs,
    lastSide,
    openSegment,
  };
}

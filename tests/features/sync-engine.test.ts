import type { SupabaseClient } from '@supabase/supabase-js';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import { createNodeSqliteExecutor } from '@/db/testing/nodeSqliteAdapter';
import type { EventRow } from '@/db/types';
import { WriteQueue } from '@/db/writeQueue';
import { createCaregiver, createChild } from '@/features/children/childrenService';
import { getEventById } from '@/features/history/historyService';
import {
  deleteEvent,
  logDiaper,
  logNote,
  logVolumeEvent,
  startSleep,
  updateEvent,
} from '@/features/logging/loggingService';
import {
  countPendingOutbox,
  countUnattemptedOutbox,
  getFirstFailedOutbox,
  listOpenConflicts,
  listPendingOutbox,
} from '@/features/sync/outboxRepository';
import { createSupabaseSyncGateway } from '@/features/sync/supabaseSyncGateway';
import {
  getSyncStatusSummary,
  pullRemoteChanges,
  pushPendingOutbox,
  resolveEventConflict,
  runFullSync,
} from '@/features/sync/syncService';
import type {
  PushEventInput,
  PushEventRemoteResult,
  RemoteHouseholdSnapshot,
  SyncedEventBundle,
  SyncRemoteGateway,
} from '@/features/sync/syncTypes';

const HOUSEHOLD_ID = 'household-sync-test-1';

async function setupSyncDb() {
  const raw = new DatabaseSync(':memory:');
  const db = createNodeSqliteExecutor(raw);
  const wq = new WriteQueue();
  await migrateDatabase(db);
  return { raw, db, wq };
}

function createMockGateway(overrides?: Partial<SyncRemoteGateway>): {
  gateway: SyncRemoteGateway;
  pushedEvents: PushEventInput[];
  pushedChildrenIds: string[];
  pushedCaregiverIds: string[];
  setOnline: (online: boolean) => void;
} {
  let online = true;
  const pushedEvents: PushEventInput[] = [];
  const pushedChildrenIds: string[] = [];
  const pushedCaregiverIds: string[] = [];
  const committedOperationIds = new Map<string, number>();

  const assertOnline = () => {
    if (!online) {
      const err = new Error('Network request failed');
      err.name = 'AuthRetryableFetchError';
      throw err;
    }
  };

  const baseGateway: SyncRemoteGateway = {
    async pushChild(_hid, child) {
      assertOnline();
      pushedChildrenIds.push(child.id);
    },
    async pushChildPreferences() {
      assertOnline();
    },
    async pushCaregiver(_hid, cg) {
      assertOnline();
      pushedCaregiverIds.push(cg.id);
    },
    async pushEvent(_hid, input): Promise<PushEventRemoteResult> {
      assertOnline();
      pushedEvents.push(input);
      const prevRev = committedOperationIds.get(input.operationId);
      if (prevRev !== undefined) {
        return { status: 'duplicate', revision: prevRev };
      }
      const nextRev = (input.baseRevision ?? 0) + 1;
      committedOperationIds.set(input.operationId, nextRev);
      return { status: 'applied', revision: nextRev };
    },
    async pullHouseholdData(): Promise<RemoteHouseholdSnapshot> {
      assertOnline();
      return {
        fetchedAt: '2026-12-21T12:00:00.000Z',
        caregivers: [],
        children: [],
        childPreferences: [],
        events: [],
        nursingSegments: [],
        volumeEntries: [],
        diaperEntries: [],
      };
    },
  };

  return {
    gateway: { ...baseGateway, ...overrides },
    pushedEvents,
    pushedChildrenIds,
    pushedCaregiverIds,
    setOnline(next: boolean) {
      online = next;
    },
  };
}

describe('Offline outbox, sync engine, and conflict resolution', () => {
  it('enqueues offline entries, retries after network failure, pushes in dependency order, and clears the outbox', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const mock = createMockGateway();
      mock.setOnline(false);

      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'America/Sao_Paulo',
      });
      const caregiver = await createCaregiver(db, wq, 'Ana');
      const bottle = await logVolumeEvent(db, wq, {
        childId: child.id,
        activityCode: 'bottle',
        amount: 120,
        unit: 'ml',
        caregiverId: caregiver.id,
        startAt: '2026-12-21T03:00:00.000Z',
      });

      // child + child_preferences + caregiver + event = 4 pending items
      expect(await countPendingOutbox(db)).toBe(4);

      // Network failure records attempts and friendly error without losing queue items
      const offlineRes = await pushPendingOutbox(db, wq, mock.gateway, HOUSEHOLD_ID);
      expect(offlineRes.abortedByError).toBe(true);
      expect(offlineRes.pushedCount).toBe(0);
      expect(await countPendingOutbox(db)).toBe(4);
      const failedItems = await listPendingOutbox(db);
      expect(failedItems.some((item) => item.attempts === 1 && Boolean(item.last_error))).toBe(
        true,
      );

      // Network restored: full sync pushes caregiver/child/preferences before event and empties outbox
      mock.setOnline(true);
      const syncResult = await runFullSync(db, wq, mock.gateway, HOUSEHOLD_ID);
      expect(syncResult.pushedCount).toBe(4);
      expect(syncResult.pendingCount).toBe(0);
      expect(syncResult.conflictCount).toBe(0);
      expect(syncResult.lastSyncAt).not.toBeNull();
      expect(mock.pushedCaregiverIds).toEqual([caregiver.id]);
      expect(mock.pushedChildrenIds).toEqual([child.id]);
      expect(mock.pushedEvents).toHaveLength(1);
      expect(mock.pushedEvents[0].event.id).toBe(bottle.id);

      const summary = await getSyncStatusSummary(db);
      expect(summary.pendingCount).toBe(0);
      expect(summary.openConflictCount).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('treats duplicate server responses idempotently without duplicating local events', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'UTC',
      });

      const mock = createMockGateway({
        async pushEvent(_hid, input): Promise<PushEventRemoteResult> {
          return {
            status: 'duplicate',
            revision: 3,
            updatedAt: input.event.updated_at,
          };
        },
      });

      const diaper = await logDiaper(db, wq, {
        childId: child.id,
        type: 'wet',
        startAt: '2026-12-21T04:00:00.000Z',
      });

      const res = await pushPendingOutbox(db, wq, mock.gateway, HOUSEHOLD_ID);
      expect(res.pushedCount).toBe(3); // child + child_preferences + diaper
      expect(await countPendingOutbox(db)).toBe(0);

      const events = await db.getAllAsync<EventRow>('SELECT * FROM events');
      expect(events).toHaveLength(1);
      expect(events[0].id).toBe(diaper.id);
      expect(events[0].revision).toBe(3);
    } finally {
      raw.close();
    }
  });

  it('consolidates offline edits on an unsent event and cancels outbox send when created and deleted offline', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const mock = createMockGateway();
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'UTC',
      });
      await pushPendingOutbox(db, wq, mock.gateway, HOUSEHOLD_ID);
      expect(await countPendingOutbox(db)).toBe(0);

      // 1) Create offline + edit offline -> single pending entry preserving base_revision: null
      const bottle = await logVolumeEvent(db, wq, {
        childId: child.id,
        activityCode: 'bottle',
        amount: 90,
        unit: 'ml',
        startAt: '2026-12-21T05:00:00.000Z',
        note: 'Primeira nota',
      });
      await updateEvent(db, wq, {
        childId: child.id,
        eventId: bottle.id,
        expectedRevision: bottle.revision,
        patch: {
          volume: { amount: 130, unit: 'ml' },
          note: 'Corrigido ainda offline',
        },
      });

      const pendingAfterEdit = await listPendingOutbox(db);
      expect(pendingAfterEdit).toHaveLength(1);
      expect(pendingAfterEdit[0].entity_id).toBe(bottle.id);
      expect(pendingAfterEdit[0].base_revision).toBeNull();
      const consolidatedBundle = JSON.parse(pendingAfterEdit[0].payload_json) as SyncedEventBundle;
      expect(consolidatedBundle.volume?.amount_ml).toBe(130);
      expect(consolidatedBundle.event.note).toBe('Corrigido ainda offline');

      await pushPendingOutbox(db, wq, mock.gateway, HOUSEHOLD_ID);
      expect(mock.pushedEvents).toHaveLength(1);
      expect(mock.pushedEvents[0].baseRevision).toBeNull();
      expect(mock.pushedEvents[0].volume?.amount_ml).toBe(130);

      // 2) Create offline + delete offline before sync -> cancels outbox entry completely
      const ephemeralNote = await logNote(db, wq, {
        childId: child.id,
        note: 'Anotação temporária',
        startAt: '2026-12-21T05:30:00.000Z',
      });
      expect(await countPendingOutbox(db)).toBe(1);

      const deleted = await deleteEvent(db, wq, {
        childId: child.id,
        eventId: ephemeralNote.id,
      });
      expect(deleted).toBe(true);
      expect(await countPendingOutbox(db)).toBe(0);

      await pushPendingOutbox(db, wq, mock.gateway, HOUSEHOLD_ID);
      expect(mock.pushedEvents).toHaveLength(1); // No delete RPC call needed
    } finally {
      raw.close();
    }
  });

  it('records open sync_conflicts on concurrent edits and resolves both keep_remote and keep_local', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'UTC',
      });

      const baseMock = createMockGateway();
      const bottleA = await logVolumeEvent(db, wq, {
        childId: child.id,
        activityCode: 'bottle',
        amount: 100,
        unit: 'ml',
        startAt: '2026-12-21T06:00:00.000Z',
        note: 'Original A',
      });
      const bottleB = await logVolumeEvent(db, wq, {
        childId: child.id,
        activityCode: 'bottle',
        amount: 80,
        unit: 'ml',
        startAt: '2026-12-21T07:00:00.000Z',
        note: 'Original B',
      });
      await pushPendingOutbox(db, wq, baseMock.gateway, HOUSEHOLD_ID);

      // Local edits on both events (base_revision = 1)
      await updateEvent(db, wq, {
        childId: child.id,
        eventId: bottleA.id,
        expectedRevision: 1,
        patch: { volume: { amount: 110, unit: 'ml' }, note: 'Versão local A' },
      });
      await updateEvent(db, wq, {
        childId: child.id,
        eventId: bottleB.id,
        expectedRevision: 1,
        patch: { volume: { amount: 95, unit: 'ml' }, note: 'Versão local B' },
      });

      const forceCalls: PushEventInput[] = [];
      const conflictMock = createMockGateway({
        async pushEvent(_hid, input): Promise<PushEventRemoteResult> {
          if (input.force) {
            forceCalls.push(input);
            return { status: 'applied', revision: (input.baseRevision ?? 2) + 1 };
          }
          const remoteAmount = input.event.id === bottleA.id ? 140 : 160;
          const remoteNote =
            input.event.id === bottleA.id ? 'Versão remota A' : 'Versão remota B';
          return {
            status: 'conflict',
            remoteRevision: 2,
            remote: {
              event: {
                ...input.event,
                note: remoteNote,
                revision: 2,
                updated_at: '2026-12-21T08:00:00+00:00',
              },
              segments: [],
              volume: {
                event_id: input.event.id,
                amount_ml: remoteAmount,
                entered_amount: remoteAmount,
                entered_unit: 'ml',
              },
              diaper: null,
            },
          };
        },
      });

      const pushRes = await pushPendingOutbox(db, wq, conflictMock.gateway, HOUSEHOLD_ID);
      expect(pushRes.conflictCount).toBe(2);

      const openConflicts = await listOpenConflicts(db);
      expect(openConflicts).toHaveLength(2);
      const conflictA = openConflicts.find((c) => c.entity_id === bottleA.id)!;
      const conflictB = openConflicts.find((c) => c.entity_id === bottleB.id)!;
      expect(conflictA.reason).toBe('revision_conflict');

      // Local DB was NOT silently overwritten before user decision
      expect((await getEventById(db, bottleA.id))?.event.note).toBe('Versão local A');

      // Resolve bottleA with keep_remote
      await resolveEventConflict(
        db,
        wq,
        conflictMock.gateway,
        HOUSEHOLD_ID,
        conflictA.id,
        'keep_remote',
      );
      const hydratedA = await getEventById(db, bottleA.id);
      expect(hydratedA?.event.note).toBe('Versão remota A');
      expect(hydratedA?.event.revision).toBe(2);
      expect(hydratedA?.volume?.amount_ml).toBe(140);

      // Resolve bottleB with keep_local
      await resolveEventConflict(
        db,
        wq,
        conflictMock.gateway,
        HOUSEHOLD_ID,
        conflictB.id,
        'keep_local',
      );
      expect(forceCalls).toHaveLength(1);
      expect(forceCalls[0].force).toBe(true);
      expect(forceCalls[0].event.id).toBe(bottleB.id);

      const hydratedB = await getEventById(db, bottleB.id);
      expect(hydratedB?.event.note).toBe('Versão local B');
      expect(hydratedB?.event.revision).toBe(3);
      expect(hydratedB?.volume?.amount_ml).toBe(95);

      const finalSummary = await getSyncStatusSummary(db);
      expect(finalSummary.openConflictCount).toBe(0);
      expect(finalSummary.pendingCount).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('protects idx_events_one_active_timer when pulling a competing active sleep timer from another device', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const baseMock = createMockGateway();
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'UTC',
      });
      await pushPendingOutbox(db, wq, baseMock.gateway, HOUSEHOLD_ID);

      // Local device started sleep at 02:10
      const localSleep = await startSleep(db, wq, {
        childId: child.id,
        startAt: '2026-12-21T02:10:00.000Z',
        eventId: 'sleep-local-newer',
      });
      expect(localSleep.status).toBe('active');

      // Remote device started sleep earlier at 02:00 (older start_at wins active slot!)
      const pullOlderRemoteMock = createMockGateway({
        async pullHouseholdData(): Promise<RemoteHouseholdSnapshot> {
          return {
            fetchedAt: '2026-12-21T02:15:00.000Z',
            caregivers: [],
            children: [],
            childPreferences: [],
            events: [
              {
                id: 'sleep-remote-older',
                child_id: child.id,
                caregiver_id: null,
                activity_code: 'sleep',
                start_at: '2026-12-21T02:00:00+00:00',
                end_at: null,
                status: 'active',
                recorded_timezone: 'UTC',
                note: 'Iniciado no celular do pai',
                revision: 1,
                last_operation_id: 'op-remote-1',
                created_at: '2026-12-21T02:00:00+00:00',
                updated_at: '2026-12-21T02:00:00+00:00',
              },
            ],
            nursingSegments: [],
            volumeEntries: [],
            diaperEntries: [],
          };
        },
      });

      const pullRes = await pullRemoteChanges(
        db,
        wq,
        pullOlderRemoteMock.gateway,
        HOUSEHOLD_ID,
      );
      expect(pullRes.conflictCount).toBe(1);

      const activeSleeps = await db.getAllAsync<EventRow>(
        "SELECT * FROM events WHERE child_id = ? AND activity_code = 'sleep' AND status = 'active'",
        [child.id],
      );
      expect(activeSleeps).toHaveLength(1);
      expect(activeSleeps[0].id).toBe('sleep-remote-older');
      expect(activeSleeps[0].start_at).toBe('2026-12-21T02:00:00.000Z');

      const conflicts = await listOpenConflicts(db);
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].reason).toBe('competing_active_timer');
    } finally {
      raw.close();
    }
  });

  it('deletes locally when pulling an event with deleted_at and normalizes +00:00 timestamps to UTC Z', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const childId = 'child-remote-1';
      const eventToKeepId = 'event-remote-keep';
      const eventToDeleteId = 'event-remote-del';

      // Initial pull creates child and two events with +00:00 offsets
      const initialPullMock = createMockGateway({
        async pullHouseholdData(): Promise<RemoteHouseholdSnapshot> {
          return {
            fetchedAt: '2026-12-21T10:00:00+00:00',
            caregivers: [],
            children: [
              {
                id: childId,
                display_name: 'Theo',
                birth_date: null,
                reporting_timezone: 'America/Sao_Paulo',
                preferred_volume_unit: 'ml',
                created_at: '2026-12-20T09:00:00+00:00',
                updated_at: '2026-12-20T09:00:00+00:00',
              },
            ],
            childPreferences: [],
            events: [
              {
                id: eventToKeepId,
                child_id: childId,
                caregiver_id: null,
                activity_code: 'note',
                start_at: '2026-12-21T09:30:00+00:00',
                end_at: null,
                status: 'completed',
                recorded_timezone: 'America/Sao_Paulo',
                note: 'Consulta pediatra',
                revision: 1,
                last_operation_id: 'op-1',
                created_at: '2026-12-21T09:30:00+00:00',
                updated_at: '2026-12-21T09:30:00+00:00',
              },
              {
                id: eventToDeleteId,
                child_id: childId,
                caregiver_id: null,
                activity_code: 'note',
                start_at: '2026-12-21T09:45:00+00:00',
                end_at: null,
                status: 'completed',
                recorded_timezone: 'America/Sao_Paulo',
                note: 'Duplicado por engano',
                revision: 1,
                last_operation_id: 'op-2',
                created_at: '2026-12-21T09:45:00+00:00',
                updated_at: '2026-12-21T09:45:00+00:00',
              },
            ],
            nursingSegments: [],
            volumeEntries: [],
            diaperEntries: [],
          };
        },
      });

      await pullRemoteChanges(db, wq, initialPullMock.gateway, HOUSEHOLD_ID);

      const kept = await getEventById(db, eventToKeepId);
      expect(kept?.event.start_at).toBe('2026-12-21T09:30:00.000Z');
      expect(kept?.event.updated_at).toBe('2026-12-21T09:30:00.000Z');
      expect(await getEventById(db, eventToDeleteId)).not.toBeNull();

      // Incremental pull brings deleted_at on eventToDeleteId
      let receivedSinceIso: string | null = null;
      const incrementalPullMock = createMockGateway({
        async pullHouseholdData(_hid, sinceIso): Promise<RemoteHouseholdSnapshot> {
          receivedSinceIso = sinceIso;
          return {
            fetchedAt: '2026-12-21T10:05:00+00:00',
            caregivers: [],
            children: [],
            childPreferences: [],
            events: [
              {
                id: eventToDeleteId,
                child_id: childId,
                caregiver_id: null,
                activity_code: 'note',
                start_at: '2026-12-21T09:45:00+00:00',
                end_at: null,
                status: 'completed',
                recorded_timezone: 'America/Sao_Paulo',
                note: 'Duplicado por engano',
                revision: 2,
                last_operation_id: 'op-3',
                created_at: '2026-12-21T09:45:00+00:00',
                updated_at: '2026-12-21T10:04:00+00:00',
                deleted_at: '2026-12-21T10:04:00+00:00',
              },
            ],
            nursingSegments: [],
            volumeEntries: [],
            diaperEntries: [],
          };
        },
      });

      await pullRemoteChanges(db, wq, incrementalPullMock.gateway, HOUSEHOLD_ID);
      expect(receivedSinceIso).toBe('2026-12-21T10:00:00.000Z');
      expect(await getEventById(db, eventToDeleteId)).toBeNull();
      expect(await getEventById(db, eventToKeepId)).not.toBeNull();
    } finally {
      raw.close();
    }
  });

  it('marks event as failed with detailed last_error when pushEvent fails repeatedly without hanging or looping', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'America/Sao_Paulo',
      });
      const firstEvent = await logVolumeEvent(db, wq, {
        childId: child.id,
        activityCode: 'bottle',
        amount: 120,
        unit: 'ml',
        startAt: '2026-12-21T03:00:00.000Z',
      });
      await logDiaper(db, wq, {
        childId: child.id,
        type: 'wet',
        startAt: '2026-12-21T03:30:00.000Z',
      });

      let pushEventCalls = 0;
      const failingMock = createMockGateway({
        async pushEvent(): Promise<PushEventRemoteResult> {
          pushEventCalls += 1;
          throw new Error('[23503] insert or update on table "events" violates foreign key constraint');
        },
      });

      const versionBeforeSync = wq.getVersion();

      const firstRun = await runFullSync(db, wq, failingMock.gateway, HOUSEHOLD_ID);
      expect(firstRun.abortedByError).toBe(true);
      expect(firstRun.isNetworkError).toBe(false);
      expect(firstRun.pushedCount).toBe(2); // child + child_preferences succeeded before event
      expect(firstRun.pendingCount).toBe(2); // two events still pending/failed
      expect(firstRun.lastError).toContain('23503');
      expect(pushEventCalls).toBe(1);
      // Outbox status bookkeeping and empty pull must not bump dataVersion
      expect(wq.getVersion()).toBe(versionBeforeSync);

      const failedAfterFirst = await getFirstFailedOutbox(db);
      expect(failedAfterFirst).not.toBeNull();
      expect(failedAfterFirst?.entity_id).toBe(firstEvent.id);
      expect(failedAfterFirst?.status).toBe('failed');
      expect(failedAfterFirst?.attempts).toBe(1);
      expect(failedAfterFirst?.last_error).toContain('23503');
      expect(await countUnattemptedOutbox(db)).toBe(1);

      const secondRun = await runFullSync(db, wq, failingMock.gateway, HOUSEHOLD_ID);
      expect(secondRun.abortedByError).toBe(true);
      expect(secondRun.pushedCount).toBe(0);
      expect(secondRun.pendingCount).toBe(2);
      expect(pushEventCalls).toBe(2);
      expect(wq.getVersion()).toBe(versionBeforeSync);

      const failedAfterSecond = await getFirstFailedOutbox(db);
      expect(failedAfterSecond?.entity_id).toBe(firstEvent.id);
      expect(failedAfterSecond?.status).toBe('failed');
      expect(failedAfterSecond?.attempts).toBe(2);
      expect(failedAfterSecond?.last_error).toContain('23503');
    } finally {
      raw.close();
    }
  });

  it('aborts a stalled remote pushEvent via timeout instead of freezing in syncing state', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'UTC',
      });
      await logDiaper(db, wq, {
        childId: child.id,
        type: 'dirty',
        startAt: '2026-12-21T04:00:00.000Z',
      });

      const stalledMock = createMockGateway({
        pushEvent(): Promise<PushEventRemoteResult> {
          return new Promise<PushEventRemoteResult>(() => {});
        },
      });

      const res = await runFullSync(db, wq, stalledMock.gateway, HOUSEHOLD_ID, undefined, {
        timeoutMs: 40,
      });

      expect(res.abortedByError).toBe(true);
      expect(res.isNetworkError).toBe(true);
      expect(res.lastError).toContain('demorou');

      const failedRow = await getFirstFailedOutbox(db);
      expect(failedRow?.status).toBe('failed');
      expect(failedRow?.attempts).toBe(1);
      expect(failedRow?.last_error).toContain('demorou');
    } finally {
      raw.close();
    }
  });

  it('sends exact snake_case RPC arguments with nulls and booleans to sync_push_event and propagates Postgres errors', async () => {
    let capturedFn = '';
    let capturedArgs: Record<string, unknown> | null = null;
    let mockRpcResult: { data: unknown; error: unknown } = {
      data: { status: 'applied', revision: 1, updated_at: '2026-12-21T05:00:00+00:00' },
      error: null,
    };

    const fakeClient = {
      rpc(fn: string, args: Record<string, unknown>) {
        capturedFn = fn;
        capturedArgs = args;
        return Promise.resolve(mockRpcResult);
      },
    } as unknown as SupabaseClient;

    const gateway = createSupabaseSyncGateway(fakeClient, { timeoutMs: 500 });

    const res = await gateway.pushEvent(HOUSEHOLD_ID, {
      operationId: 'op-rpc-1',
      action: 'upsert',
      baseRevision: null,
      force: false,
      event: {
        id: 'ev-rpc-1',
        child_id: 'child-rpc-1',
        caregiver_id: '',
        activity_code: 'diaper',
        start_at: '2026-12-21T05:00:00.000Z',
        end_at: '',
        status: 'completed',
        recorded_timezone: 'America/Sao_Paulo',
        note: '',
        revision: 1,
        last_operation_id: 'op-rpc-1',
        created_at: '2026-12-21T05:00:00.000Z',
        updated_at: '2026-12-21T05:00:00.000Z',
      },
      segments: [],
      volume: null,
      diaper: {
        event_id: 'ev-rpc-1',
        is_wet: 1,
        is_dirty: 0,
      },
    });

    expect(res.status).toBe('applied');
    expect(capturedFn).toBe('sync_push_event');
    expect(capturedArgs).toEqual({
      p_household_id: HOUSEHOLD_ID,
      p_operation_id: 'op-rpc-1',
      p_action: 'upsert',
      p_base_revision: null,
      p_force: false,
      p_event: {
        id: 'ev-rpc-1',
        child_id: 'child-rpc-1',
        caregiver_id: null,
        activity_code: 'diaper',
        start_at: '2026-12-21T05:00:00.000Z',
        end_at: null,
        status: 'completed',
        recorded_timezone: 'America/Sao_Paulo',
        note: null,
        created_at: '2026-12-21T05:00:00.000Z',
        updated_at: '2026-12-21T05:00:00.000Z',
      },
      p_segments: [],
      p_volume: null,
      p_diaper: {
        event_id: 'ev-rpc-1',
        is_wet: true,
        is_dirty: false,
      },
    });

    mockRpcResult = {
      data: null,
      error: {
        code: '42501',
        message: 'new row violates row-level security policy',
        details: 'Failing row contains (events).',
        hint: 'Check household membership',
      },
    };

    await expect(
      gateway.pushEvent(HOUSEHOLD_ID, {
        operationId: 'op-rpc-2',
        action: 'upsert',
        baseRevision: null,
        force: false,
        event: {
          id: 'ev-rpc-2',
          child_id: 'child-rpc-1',
          caregiver_id: null,
          activity_code: 'note',
          start_at: '2026-12-21T05:05:00.000Z',
          end_at: null,
          status: 'completed',
          recorded_timezone: 'UTC',
          note: 'Teste RLS',
          revision: 1,
          last_operation_id: 'op-rpc-2',
          created_at: '2026-12-21T05:05:00.000Z',
          updated_at: '2026-12-21T05:05:00.000Z',
        },
        segments: [],
        volume: null,
        diaper: null,
      }),
    ).rejects.toThrow('[42501] — new row violates row-level security policy');
  });

  it('self-heals missing child FK (23503 events_child_id_fkey) by pushing child and preferences before retrying pushEvent once', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'America/Sao_Paulo',
      });
      // Simulate a child that already existed locally before outbox tracking
      await db.runAsync('DELETE FROM sync_outbox');

      const bottle = await logVolumeEvent(db, wq, {
        childId: child.id,
        activityCode: 'bottle',
        amount: 110,
        unit: 'ml',
        startAt: '2026-12-21T06:00:00.000Z',
      });
      expect(await countPendingOutbox(db)).toBe(1);

      const callOrder: string[] = [];
      let pushedPrefsCount = 0;
      let eventAttempts = 0;

      const recoveryMock = createMockGateway({
        async pushChild(_hid, pushedChild) {
          callOrder.push(`pushChild:${pushedChild.id}`);
        },
        async pushChildPreferences(_hid, childId, prefs) {
          callOrder.push(`pushChildPreferences:${childId}`);
          pushedPrefsCount = prefs.length;
        },
        async pushEvent(_hid, input): Promise<PushEventRemoteResult> {
          eventAttempts += 1;
          callOrder.push(`pushEvent:${eventAttempts}:${input.event.id}`);
          if (eventAttempts === 1) {
            throw new Error(
              '[23503] — insert or update on table "events" violates foreign key constraint "events_child_id_fkey"',
            );
          }
          return { status: 'applied', revision: 1 };
        },
      });

      const res = await pushPendingOutbox(db, wq, recoveryMock.gateway, HOUSEHOLD_ID);
      expect(res.abortedByError).toBe(false);
      expect(res.pushedCount).toBe(1);
      expect(await countPendingOutbox(db)).toBe(0);
      expect(pushedPrefsCount).toBeGreaterThan(0);
      expect(callOrder).toEqual([
        `pushEvent:1:${bottle.id}`,
        `pushChild:${child.id}`,
        `pushChildPreferences:${child.id}`,
        `pushEvent:2:${bottle.id}`,
      ]);
    } finally {
      raw.close();
    }
  });

  it('self-heals missing caregiver FK (23503 events_caregiver_id_fkey) with local caregiver or null fallback and caps retries at 1', async () => {
    const { raw, db, wq } = await setupSyncDb();
    try {
      const child = await createChild(db, wq, {
        displayName: 'Helena',
        reportingTimezone: 'UTC',
      });
      const caregiver = await createCaregiver(db, wq, 'Ana');
      await db.runAsync('DELETE FROM sync_outbox');

      await logDiaper(db, wq, {
        childId: child.id,
        type: 'wet',
        caregiverId: caregiver.id,
        startAt: '2026-12-21T07:00:00.000Z',
      });

      const pushedCaregivers: string[] = [];
      let attempts = 0;
      const cgRecoveryMock = createMockGateway({
        async pushCaregiver(_hid, cg) {
          pushedCaregivers.push(cg.id);
        },
        async pushEvent(): Promise<PushEventRemoteResult> {
          attempts += 1;
          if (attempts === 1) {
            throw new Error(
              '[23503] — insert or update on table "events" violates foreign key constraint "events_caregiver_id_fkey"',
            );
          }
          return { status: 'applied', revision: 1 };
        },
      });

      const res1 = await pushPendingOutbox(db, wq, cgRecoveryMock.gateway, HOUSEHOLD_ID);
      expect(res1.abortedByError).toBe(false);
      expect(pushedCaregivers).toEqual([caregiver.id]);
      expect(await countPendingOutbox(db)).toBe(0);

      // Now simulate an outbox event referencing a caregiver deleted locally -> retry with caregiver_id: null
      await logNote(db, wq, {
        childId: child.id,
        caregiverId: caregiver.id,
        note: 'Nota com cuidador removido',
        startAt: '2026-12-21T07:30:00.000Z',
      });
      await db.runAsync('DELETE FROM caregivers WHERE id = ?', [caregiver.id]);

      const receivedCaregiverIds: Array<string | null> = [];
      let orphanAttempts = 0;
      const orphanCgMock = createMockGateway({
        async pushEvent(_hid, input): Promise<PushEventRemoteResult> {
          orphanAttempts += 1;
          receivedCaregiverIds.push(input.event.caregiver_id);
          if (orphanAttempts === 1) {
            throw new Error(
              '[23503] — insert or update on table "events" violates foreign key constraint "events_caregiver_id_fkey"',
            );
          }
          return { status: 'applied', revision: 1 };
        },
      });

      const res2 = await pushPendingOutbox(db, wq, orphanCgMock.gateway, HOUSEHOLD_ID);
      expect(res2.abortedByError).toBe(false);
      expect(receivedCaregiverIds).toEqual([caregiver.id, null]);
      expect(await countPendingOutbox(db)).toBe(0);

      // Cap retries at 1 when FK error persists
      await logNote(db, wq, {
        childId: child.id,
        note: 'Nota com FK persistente',
        startAt: '2026-12-21T08:00:00.000Z',
      });

      let persistentCalls = 0;
      const persistentFkMock = createMockGateway({
        async pushEvent(): Promise<PushEventRemoteResult> {
          persistentCalls += 1;
          throw new Error(
            '[23503] — insert or update on table "events" violates foreign key constraint "events_child_id_fkey"',
          );
        },
      });

      const res3 = await pushPendingOutbox(db, wq, persistentFkMock.gateway, HOUSEHOLD_ID);
      expect(res3.abortedByError).toBe(true);
      expect(persistentCalls).toBe(2); // 1 initial attempt + at most 1 retry
    } finally {
      raw.close();
    }
  });
});

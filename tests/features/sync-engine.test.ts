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
  listOpenConflicts,
  listPendingOutbox,
} from '@/features/sync/outboxRepository';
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
});

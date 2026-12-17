import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import { createNodeSqliteExecutor } from '@/db/testing/nodeSqliteAdapter';
import { WriteQueue } from '@/db/writeQueue';
import {
  createCaregiver,
  createChild,
  getHouseholdSettings,
  setHouseholdSetting,
} from '@/features/children/childrenService';
import { ConflictError, ValidationError } from '@/features/common/errors';
import {
  getHandoffSummary,
  getLastBottleVolume,
  getPatternsSummary,
  getTimelineForDay,
  getTodaySnapshot,
} from '@/features/history/historyService';
import {
  computeNursingDurations,
  deleteEvent,
  logDiaper,
  logRetrospectiveNursing,
  logSleepRetrospective,
  logVolumeEvent,
  startNursing,
  startSleep,
  stopNursing,
  stopSleep,
  switchNursingSide,
  updateEvent,
} from '@/features/logging/loggingService';
import { localDateAndTimeToUtcIso } from '@/features/time/timezone';

function makeClock(iso: string) {
  return {
    clock: () => new Date(iso),
    uuid: () => crypto.randomUUID(),
  };
}

async function setupDb() {
  const raw = new DatabaseSync(':memory:');
  const db = createNodeSqliteExecutor(raw);
  const wq = new WriteQueue();
  await migrateDatabase(db);
  return { raw, db, wq };
}

describe('Care logging workflows and history read models', () => {
  it('replays the example night shift: 02:10 nurse left -> 02:18 switch right -> 02:24 stop', async () => {
    const { raw, db, wq } = await setupDb();
    try {
      const tz = 'America/New_York';
      const child = await createChild(db, wq, {
        displayName: 'Mila',
        reportingTimezone: tz,
        preferredVolumeUnit: 'ml',
      });

      const t0210 = localDateAndTimeToUtcIso('2026-10-10', '02:10', tz);
      const t0218 = localDateAndTimeToUtcIso('2026-10-10', '02:18', tz);
      const t0224 = localDateAndTimeToUtcIso('2026-10-10', '02:24', tz);

      const started = await startNursing(
        db,
        wq,
        { childId: child.id, side: 'left', startAt: t0210 },
        makeClock(t0210),
      );

      const switched = await switchNursingSide(
        db,
        wq,
        {
          childId: child.id,
          eventId: started.event.id,
          currentSegmentId: started.segments[0].id,
          transitionAt: t0218,
          operationId: 'op-switch-1',
        },
        makeClock(t0218),
      );

      // Idempotent retry with same operationId returns committed state
      const retriedSwitch = await switchNursingSide(
        db,
        wq,
        {
          childId: child.id,
          eventId: started.event.id,
          currentSegmentId: started.segments[0].id,
          transitionAt: t0218,
          operationId: 'op-switch-1',
        },
        makeClock(t0218),
      );
      expect(retriedSwitch.segments).toHaveLength(2);
      expect(retriedSwitch.event.revision).toBe(switched.event.revision);

      const stopped = await stopNursing(
        db,
        wq,
        { childId: child.id, eventId: started.event.id, endAt: t0224 },
        makeClock(t0224),
      );

      const dur = computeNursingDurations(stopped.segments, t0224);
      expect(dur.totalMs).toBe(14 * 60_000);
      expect(dur.leftMs).toBe(8 * 60_000);
      expect(dur.rightMs).toBe(6 * 60_000);
      expect(dur.lastSide).toBe('right');

      const today = await getTodaySnapshot(db, child.id);
      expect(today?.lastFeed?.event.id).toBe(started.event.id);
      expect(today?.lastUsedNursingSide).toBe('right');
    } finally {
      raw.close();
    }
  });

  it('preserves switch times when editing a note and moves segments with a rescheduled feed', async () => {
    const { raw, db, wq } = await setupDb();
    try {
      const child = await createChild(db, wq, { displayName: 'Mila', reportingTimezone: 'UTC' });
      const feed = await startNursing(db, wq, {
        childId: child.id, startAt: '2026-10-10T02:10:30.200Z', side: 'left',
      });
      const ids = { childId: child.id, eventId: feed.event.id };
      await switchNursingSide(db, wq, {
        ...ids, currentSegmentId: feed.segments[0].id, transitionAt: '2026-10-10T02:11:25.050Z',
      });
      const stopped = await stopNursing(db, wq, { ...ids, endAt: '2026-10-10T02:12:10.000Z' });
      const edited = await updateEvent(db, wq, {
        ...ids, expectedRevision: stopped.event.revision, patch: { note: 'After nap' },
      });
      expect(edited.segments).toEqual(stopped.segments);
      const moved = await updateEvent(db, wq, {
        ...ids, expectedRevision: edited.event.revision, patch: { startAt: '2026-10-10T03:10:30.200Z' },
      });
      expect(moved.segments[1].start_at).toBe('2026-10-10T03:11:25.050Z');
      expect(moved.segments[0].end_at).toBe(moved.segments[1].start_at);
      expect(moved.event.end_at).toBe('2026-10-10T03:12:10.000Z');
      expect(moved.segments[1].end_at).toBe(moved.event.end_at);
    } finally {
      raw.close();
    }
  });

  it('tolerates double-taps, supports simultaneous sleep + nursing, and isolates twin profiles', async () => {
    const { raw, db, wq } = await setupDb();
    try {
      const tz = 'UTC';
      const mila = await createChild(db, wq, { displayName: 'Mila', reportingTimezone: tz });
      const leo = await createChild(db, wq, { displayName: 'Leo', reportingTimezone: tz });

      const s1 = await startSleep(db, wq, { childId: mila.id, startAt: '2026-10-10T02:00:00.000Z' });
      const s2 = await startSleep(db, wq, { childId: mila.id, startAt: '2026-10-10T02:00:01.000Z' });
      expect(s2.id).toBe(s1.id);

      // Simultaneous nursing while sleep is active
      const n1 = await startNursing(db, wq, {
        childId: mila.id,
        side: 'left',
        startAt: '2026-10-10T02:10:00.000Z',
      });
      expect(n1.event.status).toBe('active');

      // Leo's snapshot remains completely isolated
      const leoSnap = await getTodaySnapshot(db, leo.id);
      expect(leoSnap?.activeSleep).toBeNull();
      expect(leoSnap?.activeNursing).toBeNull();
      expect(leoSnap?.recentEvents).toHaveLength(0);

      // Invalid stop time rolls back and preserves active sleep
      await expect(
        stopSleep(db, wq, {
          childId: mila.id,
          eventId: s1.id,
          endAt: '2026-10-10T01:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      const milaSnap = await getTodaySnapshot(db, mila.id);
      expect(milaSnap?.activeSleep?.event.status).toBe('active');

      // Double stop sleep is idempotent
      const stopped1 = await stopSleep(db, wq, {
        childId: mila.id,
        eventId: s1.id,
        endAt: '2026-10-10T03:00:00.000Z',
      });
      const stopped2 = await stopSleep(db, wq, {
        childId: mila.id,
        eventId: s1.id,
        endAt: '2026-10-10T03:05:00.000Z',
      });
      expect(stopped2.end_at).toBe(stopped1.end_at);

      // Revision conflict check
      await expect(
        updateEvent(db, wq, {
          childId: mila.id,
          eventId: s1.id,
          expectedRevision: 1,
          patch: { note: 'stale' },
        }),
      ).rejects.toBeInstanceOf(ConflictError);
    } finally {
      raw.close();
    }
  });

  it('handles "Forgot a bottle yesterday", "Handing over at 06:00", and Patterns midnight split', async () => {
    const { raw, db, wq } = await setupDb();
    try {
      const tz = 'America/New_York';
      const mila = await createChild(db, wq, {
        displayName: 'Mila',
        reportingTimezone: tz,
        preferredVolumeUnit: 'ml',
      });
      const dad = await createCaregiver(db, wq, 'Dad');

      // Today's 04:50 bottle (80 mL), 05:12 wet diaper, 05:35 sleep started
      const t0450 = localDateAndTimeToUtcIso('2026-10-11', '04:50', tz);
      const t0512 = localDateAndTimeToUtcIso('2026-10-11', '05:12', tz);
      const t0535 = localDateAndTimeToUtcIso('2026-10-11', '05:35', tz);
      const t0600 = localDateAndTimeToUtcIso('2026-10-11', '06:00', tz);

      const todayBottle = await logVolumeEvent(db, wq, {
        childId: mila.id,
        activityCode: 'bottle',
        amount: 80,
        unit: 'ml',
        startAt: t0450,
        caregiverId: dad.id,
        note: 'Took full bottle well',
      });
      await logDiaper(db, wq, { childId: mila.id, type: 'wet', startAt: t0512 });
      await startSleep(db, wq, { childId: mila.id, startAt: t0535 });

      // Forgot a bottle yesterday (2026-10-10 21:00, 110 mL)
      const yesterdayBottleAt = localDateAndTimeToUtcIso('2026-10-10', '21:00', tz);
      await logVolumeEvent(db, wq, {
        childId: mila.id,
        activityCode: 'bottle',
        amount: 110,
        unit: 'ml',
        startAt: yesterdayBottleAt,
      });

      // Today's latest feed remains today's 04:50 bottle
      const todaySnap = await getTodaySnapshot(db, mila.id);
      expect(todaySnap?.lastFeed?.event.id).toBe(todayBottle.id);

      // Yesterday's timeline shows the backdated bottle
      const yesterdayTimeline = await getTimelineForDay(db, {
        childId: mila.id,
        dateKey: '2026-10-10',
        nowIso: t0600,
      });
      expect(yesterdayTimeline?.events).toHaveLength(1);
      expect(yesterdayTimeline?.events[0].volume?.amount_ml).toBe(110);

      // Handoff at 06:00 since midnight
      const midnightIso = localDateAndTimeToUtcIso('2026-10-11', '00:00', tz);
      const handoff = await getHandoffSummary(db, {
        childId: mila.id,
        sinceIso: midnightIso,
        nowIso: t0600,
      });
      expect(handoff?.activeSleep?.event.start_at).toBe(t0535);
      expect(handoff?.lastFeed?.item.event.id).toBe(todayBottle.id);
      expect(handoff?.lastFeed?.predatesShift).toBe(false);
      expect(handoff?.totals.bottleMl).toBe(80);
      expect(handoff?.totals.diaperWetOnly).toBe(1);
      expect(handoff?.totals.sleepMs).toBe(25 * 60_000);
      expect(handoff?.notes).toHaveLength(1);

      // Patterns over 7 days ending 2026-10-11
      const patterns = await getPatternsSummary(db, {
        childId: mila.id,
        endDateKey: '2026-10-11',
        mode: 'week',
        nowIso: t0600,
      });
      expect(patterns?.days).toHaveLength(7);
      const oct09 = patterns?.days.find((d) => d.dateKey === '2026-10-09');
      const oct10 = patterns?.days.find((d) => d.dateKey === '2026-10-10');
      const oct11 = patterns?.days.find((d) => d.dateKey === '2026-10-11');
      expect(oct09?.hasEntries).toBe(false);
      expect(oct10?.hasEntries).toBe(true);
      expect(oct10?.bottleMl).toBe(110);
      expect(oct10?.sleepMs).toBe(0); // measured zero on a day with entries
      expect(oct11?.isInProgress).toBe(true);
      expect(oct11?.sleepMs).toBe(25 * 60_000);

      // Undo / delete works cleanly
      const deleted = await deleteEvent(db, wq, { childId: mila.id, eventId: todayBottle.id });
      expect(deleted).toBe(true);
    } finally {
      raw.close();
    }
  });

  it('normalizes empty-string active_caregiver_id to null without FK errors and preserves overnight sleep + nursing lastSide on edit', async () => {
    const { raw, db, wq } = await setupDb();
    try {
      const tz = 'America/New_York';
      const mila = await createChild(db, wq, { displayName: 'Mila', reportingTimezone: tz });

      // Simulate selecting "None" for active caregiver in Settings
      await setHouseholdSetting(db, wq, 'active_caregiver_id', '');
      const settings = await getHouseholdSettings(db);
      expect(settings.active_caregiver_id).toBeNull();

      // Passing '' directly to logging commands also normalizes to null under PRAGMA foreign_keys = ON
      const diaper = await logDiaper(db, wq, {
        childId: mila.id,
        type: 'wet',
        caregiverId: '',
        startAt: '2026-10-10T12:00:00.000Z',
      });
      expect(diaper.caregiver_id).toBeNull();

      // Overnight sleep edit preserves cross-midnight end date and splits accurately
      const sleep = await logSleepRetrospective(db, wq, {
        childId: mila.id,
        startAt: localDateAndTimeToUtcIso('2026-10-10', '22:30', tz),
        endAt: localDateAndTimeToUtcIso('2026-10-11', '06:00', tz),
      });
      await updateEvent(db, wq, {
        childId: mila.id,
        eventId: sleep.id,
        expectedRevision: sleep.revision,
        patch: {
          endAt: localDateAndTimeToUtcIso('2026-10-11', '06:15', tz),
        },
      });
      const patterns = await getPatternsSummary(db, {
        childId: mila.id,
        endDateKey: '2026-10-11',
        mode: 'week',
        nowIso: localDateAndTimeToUtcIso('2026-10-11', '12:00', tz),
      });
      const oct10 = patterns?.days.find((d) => d.dateKey === '2026-10-10');
      const oct11 = patterns?.days.find((d) => d.dateKey === '2026-10-11');
      expect(oct10?.sleepMs).toBe(90 * 60_000);
      expect(oct11?.sleepMs).toBe(375 * 60_000);

      // Nursing edit ending on left side preserves lastSide === 'left'
      const nursing = await logRetrospectiveNursing(db, wq, {
        childId: mila.id,
        startAt: localDateAndTimeToUtcIso('2026-10-11', '08:00', tz),
        leftMinutes: 6,
        rightMinutes: 8,
        firstSide: 'right',
      });
      const updatedNursing = await updateEvent(db, wq, {
        childId: mila.id,
        eventId: nursing.event.id,
        expectedRevision: nursing.event.revision,
        patch: {
          nursingSegments: [
            { side: 'right', minutes: 7 },
            { side: 'left', minutes: 9 },
          ],
        },
      });
      const dur = computeNursingDurations(updatedNursing.segments, updatedNursing.event.end_at!);
      expect(dur.lastSide).toBe('left');
      expect(dur.leftMs).toBe(9 * 60_000);
      expect(dur.rightMs).toBe(7 * 60_000);
    } finally {
      raw.close();
    }
  });

  it('exposes lastWakeUpCaregiverName and lastBottleVolume in TodaySnapshot and getLastBottleVolume', async () => {
    const { raw, db, wq } = await setupDb();
    try {
      const tz = 'America/Sao_Paulo';
      const mila = await createChild(db, wq, {
        displayName: 'Mila',
        reportingTimezone: tz,
        preferredVolumeUnit: 'ml',
      });
      const leo = await createChild(db, wq, {
        displayName: 'Leo',
        reportingTimezone: tz,
        preferredVolumeUnit: 'ml',
      });
      const ana = await createCaregiver(db, wq, 'Ana');
      const bruno = await createCaregiver(db, wq, 'Bruno');

      const emptySnap = await getTodaySnapshot(db, mila.id);
      expect(emptySnap?.lastWakeUpCaregiverName).toBeNull();
      expect(emptySnap?.lastBottleVolume).toBeNull();
      expect(await getLastBottleVolume(db, mila.id)).toBeNull();

      // Pumping should not count as lastBottleVolume
      await logVolumeEvent(db, wq, {
        childId: mila.id,
        activityCode: 'pumping',
        amount: 70,
        unit: 'ml',
        startAt: localDateAndTimeToUtcIso('2026-10-11', '01:00', tz),
        caregiverId: ana.id,
      });
      expect(await getLastBottleVolume(db, mila.id)).toBeNull();

      await logSleepRetrospective(db, wq, {
        childId: mila.id,
        startAt: localDateAndTimeToUtcIso('2026-10-11', '01:15', tz),
        endAt: localDateAndTimeToUtcIso('2026-10-11', '03:45', tz),
        caregiverId: ana.id,
      });

      const firstBottle = await logVolumeEvent(db, wq, {
        childId: mila.id,
        activityCode: 'bottle',
        amount: 90,
        unit: 'ml',
        startAt: localDateAndTimeToUtcIso('2026-10-11', '04:00', tz),
        caregiverId: ana.id,
      });

      const secondBottle = await logVolumeEvent(db, wq, {
        childId: mila.id,
        activityCode: 'bottle',
        amount: 125,
        unit: 'ml',
        startAt: localDateAndTimeToUtcIso('2026-10-11', '07:00', tz),
        caregiverId: bruno.id,
      });

      // More recent nursing changes lastFeed to nursing, while lastBottleVolume stays on secondBottle
      await logRetrospectiveNursing(db, wq, {
        childId: mila.id,
        startAt: localDateAndTimeToUtcIso('2026-10-11', '09:30', tz),
        leftMinutes: 10,
        rightMinutes: 5,
        firstSide: 'left',
        caregiverId: bruno.id,
      });

      expect(firstBottle.id).not.toBe(secondBottle.id);

      const snap = await getTodaySnapshot(db, mila.id);
      expect(snap?.lastWakeUpCaregiverName).toBe('Ana');
      expect(snap?.lastFeed?.event.activity_code).toBe('nursing');
      expect(snap?.lastFeed?.caregiverName).toBe('Bruno');
      expect(snap?.lastBottleVolume).toEqual({
        event_id: secondBottle.id,
        amount_ml: 125,
        entered_amount: 125,
        entered_unit: 'ml',
      });
      expect(await getLastBottleVolume(db, mila.id)).toEqual(snap?.lastBottleVolume);
      expect(await getLastBottleVolume(db, leo.id)).toBeNull();

      // A newer completed sleep without caregiver clears lastWakeUpCaregiverName to null
      await logSleepRetrospective(db, wq, {
        childId: mila.id,
        startAt: localDateAndTimeToUtcIso('2026-10-11', '10:00', tz),
        endAt: localDateAndTimeToUtcIso('2026-10-11', '11:15', tz),
      });
      const updatedSnap = await getTodaySnapshot(db, mila.id);
      expect(updatedSnap?.lastWakeUpCaregiverName).toBeNull();
    } finally {
      raw.close();
    }
  });
});

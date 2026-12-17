import type {
  ActivityCode,
  ChildRow,
  DiaperEntryRow,
  EventRow,
  NursingSegmentRow,
  NursingSide,
  SqliteExecutor,
  VolumeEntryRow,
  VolumeUnit,
} from '@/db/types';
import { getChildById, getChildShortcuts, type ChildShortcutPreference } from '@/features/children/childrenService';
import { computeNursingDurations } from '@/features/logging/loggingService';
import {
  getLocalDateKey,
  getLocalDayBoundsUtc,
  shiftDateKey,
  splitIntervalByLocalDays,
} from '@/features/time/timezone';

export interface HydratedEvent {
  event: EventRow;
  caregiverName: string | null;
  segments: NursingSegmentRow[];
  volume: VolumeEntryRow | null;
  diaper: DiaperEntryRow | null;
}

interface JoinedEventRow extends EventRow {
  caregiver_name: string | null;
  amount_ml: number | null;
  entered_amount: number | null;
  entered_unit: VolumeUnit | null;
  is_wet: number | null;
  is_dirty: number | null;
}

async function hydrateJoinedRows(
  db: SqliteExecutor,
  rows: JoinedEventRow[],
): Promise<HydratedEvent[]> {
  if (rows.length === 0) return [];

  const nursingIds = rows.filter((r) => r.activity_code === 'nursing').map((r) => r.id);
  const segmentsByEvent = new Map<string, NursingSegmentRow[]>();

  // Leave room under SQLite's parameter limit for long date-range exports.
  for (let offset = 0; offset < nursingIds.length; offset += 900) {
    const batch = nursingIds.slice(offset, offset + 900);
    const placeholders = batch.map(() => '?').join(',');
    const segRows = await db.getAllAsync<NursingSegmentRow>(
      `SELECT * FROM nursing_segments WHERE event_id IN (${placeholders}) ORDER BY segment_index ASC`,
      batch,
    );
    for (const seg of segRows) {
      const list = segmentsByEvent.get(seg.event_id) ?? [];
      list.push(seg);
      segmentsByEvent.set(seg.event_id, list);
    }
  }

  return rows.map((r) => {
    const event: EventRow = {
      id: r.id,
      child_id: r.child_id,
      caregiver_id: r.caregiver_id,
      activity_code: r.activity_code,
      start_at: r.start_at,
      end_at: r.end_at,
      status: r.status,
      recorded_timezone: r.recorded_timezone,
      note: r.note,
      revision: r.revision,
      last_operation_id: r.last_operation_id,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };

    const volume: VolumeEntryRow | null =
      r.amount_ml !== null && r.entered_amount !== null && r.entered_unit !== null
        ? {
            event_id: r.id,
            amount_ml: r.amount_ml,
            entered_amount: r.entered_amount,
            entered_unit: r.entered_unit,
          }
        : null;

    const diaper: DiaperEntryRow | null =
      r.is_wet !== null && r.is_dirty !== null
        ? {
            event_id: r.id,
            is_wet: r.is_wet,
            is_dirty: r.is_dirty,
          }
        : null;

    return {
      event,
      caregiverName: r.caregiver_name ?? null,
      segments: segmentsByEvent.get(r.id) ?? [],
      volume,
      diaper,
    };
  });
}

const BASE_EVENT_SELECT = `
  SELECT
    e.*,
    c.display_name AS caregiver_name,
    ve.amount_ml,
    ve.entered_amount,
    ve.entered_unit,
    de.is_wet,
    de.is_dirty
  FROM events e
  LEFT JOIN caregivers c ON c.id = e.caregiver_id
  LEFT JOIN volume_entries ve ON ve.event_id = e.id
  LEFT JOIN diaper_entries de ON de.event_id = e.id
`;

export async function getEventsStartingInRange(
  db: SqliteExecutor,
  childId: string,
  startIso: string,
  endIso: string,
): Promise<HydratedEvent[]> {
  const rows = await db.getAllAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ? AND e.start_at >= ? AND e.start_at < ?
     ORDER BY e.start_at ASC, e.id ASC`,
    [childId, startIso, endIso],
  );
  return hydrateJoinedRows(db, rows);
}

export async function getEventById(
  db: SqliteExecutor,
  eventId: string,
): Promise<HydratedEvent | null> {
  const row = await db.getFirstAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT} WHERE e.id = ?`,
    [eventId],
  );
  if (!row) return null;
  const [hydrated] = await hydrateJoinedRows(db, [row]);
  return hydrated ?? null;
}

export async function getLastBottleVolume(
  db: SqliteExecutor,
  childId: string,
): Promise<VolumeEntryRow | null> {
  const row = await db.getFirstAsync<VolumeEntryRow>(
    `SELECT ve.event_id, ve.amount_ml, ve.entered_amount, ve.entered_unit
     FROM volume_entries ve
     JOIN events e ON e.id = ve.event_id
     WHERE e.child_id = ? AND e.activity_code = 'bottle' AND e.status = 'completed'
     ORDER BY e.start_at DESC, e.id DESC
     LIMIT 1`,
    [childId],
  );
  return row ?? null;
}

export interface TodaySnapshot {
  child: ChildRow;
  activeSleep: HydratedEvent | null;
  lastWakeUpAt: string | null;
  lastWakeUpCaregiverName: string | null;
  activeNursing: HydratedEvent | null;
  lastFeed: HydratedEvent | null;
  lastBottleVolume: VolumeEntryRow | null;
  lastUsedNursingSide: NursingSide | null;
  lastDiaper: HydratedEvent | null;
  shortcuts: ChildShortcutPreference[];
  recentEvents: HydratedEvent[];
  totalEventsForChild: number;
}

export async function getTodaySnapshot(
  db: SqliteExecutor,
  childId: string,
): Promise<TodaySnapshot | null> {
  const child = await getChildById(db, childId);
  if (!child) return null;

  const activeSleepRow = await db.getFirstAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ? AND e.activity_code = 'sleep' AND e.status = 'active'
     ORDER BY e.start_at DESC LIMIT 1`,
    [childId],
  );

  const lastCompletedSleepRow = await db.getFirstAsync<{
    end_at: string;
    caregiver_name: string | null;
  }>(
    `SELECT e.end_at, c.display_name AS caregiver_name
     FROM events e
     LEFT JOIN caregivers c ON c.id = e.caregiver_id
     WHERE e.child_id = ? AND e.activity_code = 'sleep' AND e.status = 'completed' AND e.end_at IS NOT NULL
     ORDER BY e.end_at DESC, e.id DESC LIMIT 1`,
    [childId],
  );

  const activeNursingRow = await db.getFirstAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ? AND e.activity_code = 'nursing' AND e.status = 'active'
     ORDER BY e.start_at DESC LIMIT 1`,
    [childId],
  );

  const lastFeedRow = await db.getFirstAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ? AND e.activity_code IN ('nursing', 'bottle') AND e.status = 'completed'
     ORDER BY e.start_at DESC, e.id DESC LIMIT 1`,
    [childId],
  );

  const lastNursingSegment = await db.getFirstAsync<{ side: NursingSide }>(
    `SELECT ns.side
     FROM nursing_segments ns
     JOIN events e ON e.id = ns.event_id
     WHERE e.child_id = ? AND e.activity_code = 'nursing'
     ORDER BY COALESCE(ns.end_at, ns.start_at) DESC, ns.segment_index DESC
     LIMIT 1`,
    [childId],
  );

  const lastDiaperRow = await db.getFirstAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ? AND e.activity_code = 'diaper' AND e.status = 'completed'
     ORDER BY e.start_at DESC, e.id DESC LIMIT 1`,
    [childId],
  );

  const recentRows = await db.getAllAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ?
     ORDER BY e.start_at DESC, e.id DESC LIMIT 5`,
    [childId],
  );

  const countRow = await db.getFirstAsync<{ c: number }>(
    'SELECT COUNT(*) AS c FROM events WHERE child_id = ?',
    [childId],
  );

  const [shortcuts, lastBottleVolume] = await Promise.all([
    getChildShortcuts(db, childId),
    getLastBottleVolume(db, childId),
  ]);

  const [activeSleep, activeNursing, lastFeed, lastDiaper] = await Promise.all([
    activeSleepRow ? hydrateJoinedRows(db, [activeSleepRow]).then((x) => x[0] ?? null) : null,
    activeNursingRow ? hydrateJoinedRows(db, [activeNursingRow]).then((x) => x[0] ?? null) : null,
    lastFeedRow ? hydrateJoinedRows(db, [lastFeedRow]).then((x) => x[0] ?? null) : null,
    lastDiaperRow ? hydrateJoinedRows(db, [lastDiaperRow]).then((x) => x[0] ?? null) : null,
  ]);
  const recentEvents = await hydrateJoinedRows(db, recentRows);

  return {
    child,
    activeSleep,
    lastWakeUpAt: lastCompletedSleepRow?.end_at ?? null,
    lastWakeUpCaregiverName: lastCompletedSleepRow?.caregiver_name ?? null,
    activeNursing,
    lastFeed,
    lastBottleVolume,
    lastUsedNursingSide: lastNursingSegment?.side ?? null,
    lastDiaper,
    shortcuts,
    recentEvents,
    totalEventsForChild: countRow?.c ?? 0,
  };
}

export async function getTimelineForDay(
  db: SqliteExecutor,
  input: {
    childId: string;
    dateKey: string;
    activityFilter?: ActivityCode | 'all';
    nowIso?: string;
  },
): Promise<{ child: ChildRow; events: HydratedEvent[] } | null> {
  const child = await getChildById(db, input.childId);
  if (!child) return null;

  const { startIso, endIso } = getLocalDayBoundsUtc(input.dateKey, child.reporting_timezone);
  const nowIso = input.nowIso ?? new Date().toISOString();
  const filter = input.activityFilter && input.activityFilter !== 'all' ? input.activityFilter : null;

  const sql = filter
    ? `${BASE_EVENT_SELECT}
       WHERE e.child_id = ?
         AND e.activity_code = ?
         AND e.start_at < ?
         AND COALESCE(e.end_at, CASE WHEN e.status = 'active' THEN ? ELSE e.start_at END) >= ?
       ORDER BY e.start_at DESC, e.id DESC`
    : `${BASE_EVENT_SELECT}
       WHERE e.child_id = ?
         AND e.start_at < ?
         AND COALESCE(e.end_at, CASE WHEN e.status = 'active' THEN ? ELSE e.start_at END) >= ?
       ORDER BY e.start_at DESC, e.id DESC`;

  const params = filter
    ? [input.childId, filter, endIso, nowIso, startIso]
    : [input.childId, endIso, nowIso, startIso];

  const rows = await db.getAllAsync<JoinedEventRow>(sql, params);
  const events = await hydrateJoinedRows(db, rows);
  return { child, events };
}

export interface HandoffSummary {
  child: ChildRow;
  sinceIso: string;
  nowIso: string;
  activeSleep: HydratedEvent | null;
  lastWakeUpAt: string | null;
  activeNursing: HydratedEvent | null;
  lastFeed: { item: HydratedEvent; predatesShift: boolean } | null;
  lastDiaper: { item: HydratedEvent; predatesShift: boolean } | null;
  totals: {
    sleepMs: number;
    nursingMs: number;
    bottleMl: number;
    pumpingMl: number;
    diaperTotal: number;
    diaperWetOnly: number;
    diaperDirtyOnly: number;
    diaperBoth: number;
  };
  notes: HydratedEvent[];
  shiftEvents: HydratedEvent[];
}

export async function getHandoffSummary(
  db: SqliteExecutor,
  input: { childId: string; sinceIso: string; nowIso: string },
): Promise<HandoffSummary | null> {
  const today = await getTodaySnapshot(db, input.childId);
  if (!today) return null;

  const sinceMs = Date.parse(input.sinceIso);
  const nowMs = Date.parse(input.nowIso);

  const rows = await db.getAllAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ?
       AND e.start_at <= ?
       AND COALESCE(e.end_at, CASE WHEN e.status = 'active' THEN ? ELSE e.start_at END) >= ?
     ORDER BY e.start_at DESC, e.id DESC`,
    [input.childId, input.nowIso, input.nowIso, input.sinceIso],
  );
  const shiftEvents = await hydrateJoinedRows(db, rows);

  let sleepMs = 0;
  let nursingMs = 0;
  let bottleMl = 0;
  let pumpingMl = 0;
  let diaperTotal = 0;
  let diaperWetOnly = 0;
  let diaperDirtyOnly = 0;
  let diaperBoth = 0;

  for (const item of shiftEvents) {
    const ev = item.event;
    if (ev.activity_code === 'sleep') {
      const s = Math.max(sinceMs, Date.parse(ev.start_at));
      const e = Math.min(nowMs, ev.end_at ? Date.parse(ev.end_at) : nowMs);
      if (e > s) sleepMs += e - s;
    } else if (ev.activity_code === 'nursing') {
      const durations = computeNursingDurations(item.segments, input.nowIso);
      if (Date.parse(ev.start_at) >= sinceMs) {
        nursingMs += durations.totalMs;
      } else {
        for (const seg of item.segments) {
          const s = Math.max(sinceMs, Date.parse(seg.start_at));
          const e = Math.min(nowMs, seg.end_at ? Date.parse(seg.end_at) : nowMs);
          if (e > s) nursingMs += e - s;
        }
      }
    } else if (ev.activity_code === 'bottle' && item.volume) {
      if (Date.parse(ev.start_at) >= sinceMs) {
        bottleMl += item.volume.amount_ml;
      }
    } else if (ev.activity_code === 'pumping' && item.volume) {
      if (Date.parse(ev.start_at) >= sinceMs) {
        pumpingMl += item.volume.amount_ml;
      }
    } else if (ev.activity_code === 'diaper' && item.diaper) {
      if (Date.parse(ev.start_at) >= sinceMs) {
        diaperTotal += 1;
        if (item.diaper.is_wet === 1 && item.diaper.is_dirty === 1) diaperBoth += 1;
        else if (item.diaper.is_wet === 1) diaperWetOnly += 1;
        else if (item.diaper.is_dirty === 1) diaperDirtyOnly += 1;
      }
    }
  }

  const notes = shiftEvents.filter((item) => Boolean(item.event.note && item.event.note.trim()));

  return {
    child: today.child,
    sinceIso: input.sinceIso,
    nowIso: input.nowIso,
    activeSleep: today.activeSleep,
    lastWakeUpAt: today.lastWakeUpAt,
    activeNursing: today.activeNursing,
    lastFeed: today.lastFeed
      ? {
          item: today.lastFeed,
          predatesShift: Date.parse(today.lastFeed.event.start_at) < sinceMs,
        }
      : null,
    lastDiaper: today.lastDiaper
      ? {
          item: today.lastDiaper,
          predatesShift: Date.parse(today.lastDiaper.event.start_at) < sinceMs,
        }
      : null,
    totals: {
      sleepMs,
      nursingMs,
      bottleMl,
      pumpingMl,
      diaperTotal,
      diaperWetOnly,
      diaperDirtyOnly,
      diaperBoth,
    },
    notes,
    shiftEvents,
  };
}

export interface DayPatternStats {
  dateKey: string;
  sleepMs: number;
  nursingMs: number;
  bottleMl: number;
  pumpingMl: number;
  diaperCount: number;
  entryCount: number;
  hasEntries: boolean;
  isInProgress: boolean;
}

export interface PatternsSummary {
  child: ChildRow;
  days: DayPatternStats[];
  totals: {
    sleepMs: number;
    nursingMs: number;
    bottleMl: number;
    pumpingMl: number;
    diaperCount: number;
  };
}

export async function getPatternsSummary(
  db: SqliteExecutor,
  input: {
    childId: string;
    endDateKey: string;
    mode: 'day' | 'week';
    nowIso: string;
  },
): Promise<PatternsSummary | null> {
  const child = await getChildById(db, input.childId);
  if (!child) return null;

  const tz = child.reporting_timezone;
  const numDays = input.mode === 'day' ? 1 : 7;
  const dateKeys: string[] = [];
  for (let i = numDays - 1; i >= 0; i -= 1) {
    dateKeys.push(shiftDateKey(input.endDateKey, -i));
  }

  const todayDateKey = getLocalDateKey(input.nowIso, tz);
  const firstBounds = getLocalDayBoundsUtc(dateKeys[0], tz);
  const lastBounds = getLocalDayBoundsUtc(dateKeys[dateKeys.length - 1], tz);

  const rows = await db.getAllAsync<JoinedEventRow>(
    `${BASE_EVENT_SELECT}
     WHERE e.child_id = ?
       AND e.start_at < ?
       AND COALESCE(e.end_at, CASE WHEN e.status = 'active' THEN ? ELSE e.start_at END) >= ?
     ORDER BY e.start_at ASC, e.id ASC`,
    [input.childId, lastBounds.endIso, input.nowIso, firstBounds.startIso],
  );
  const events = await hydrateJoinedRows(db, rows);

  const dayMap = new Map<string, DayPatternStats>();
  for (const dk of dateKeys) {
    dayMap.set(dk, {
      dateKey: dk,
      sleepMs: 0,
      nursingMs: 0,
      bottleMl: 0,
      pumpingMl: 0,
      diaperCount: 0,
      entryCount: 0,
      hasEntries: false,
      isInProgress: dk === todayDateKey,
    });
  }

  for (const item of events) {
    const ev = item.event;
    const startDk = getLocalDateKey(ev.start_at, tz);
    const startDay = dayMap.get(startDk);
    if (startDay) {
      startDay.entryCount += 1;
      startDay.hasEntries = true;
    }

    if (ev.activity_code === 'sleep') {
      const effectiveEnd = ev.end_at ?? (ev.status === 'active' ? input.nowIso : ev.start_at);
      const slices = splitIntervalByLocalDays(ev.start_at, effectiveEnd, tz);
      for (const slice of slices) {
        const day = dayMap.get(slice.dateKey);
        if (day) {
          day.sleepMs += slice.durationMs;
          day.hasEntries = true;
        }
      }
    } else if (ev.activity_code === 'nursing') {
      const durations = computeNursingDurations(item.segments, input.nowIso);
      if (startDay) {
        startDay.nursingMs += durations.totalMs;
      }
    } else if (ev.activity_code === 'bottle' && item.volume) {
      if (startDay) {
        startDay.bottleMl += item.volume.amount_ml;
      }
    } else if (ev.activity_code === 'pumping' && item.volume) {
      if (startDay) {
        startDay.pumpingMl += item.volume.amount_ml;
      }
    } else if (ev.activity_code === 'diaper') {
      if (startDay) {
        startDay.diaperCount += 1;
      }
    }
  }

  const days = dateKeys.map((dk) => dayMap.get(dk)!);
  const totals = days.reduce(
    (acc, d) => ({
      sleepMs: acc.sleepMs + d.sleepMs,
      nursingMs: acc.nursingMs + d.nursingMs,
      bottleMl: acc.bottleMl + d.bottleMl,
      pumpingMl: acc.pumpingMl + d.pumpingMl,
      diaperCount: acc.diaperCount + d.diaperCount,
    }),
    { sleepMs: 0, nursingMs: 0, bottleMl: 0, pumpingMl: 0, diaperCount: 0 },
  );

  return { child, days, totals };
}

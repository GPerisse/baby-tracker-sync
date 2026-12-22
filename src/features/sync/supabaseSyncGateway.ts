import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ActivityCode,
  CaregiverRow,
  ChildPreferenceRow,
  ChildRow,
  DiaperEntryRow,
  EventRow,
  EventStatus,
  NursingSegmentRow,
  NursingSide,
  SyncOutboxAction,
  VolumeEntryRow,
  VolumeUnit,
} from '@/db/types';
import { ValidationError } from '@/features/common/errors';
import { getSupabaseClient } from '@/platform/supabaseClient';
import {
  normalizeNullableUtcIso,
  normalizeUtcIso,
  type PushEventInput,
  type PushEventRemoteResult,
  type RemoteCaregiverRecord,
  type RemoteChildRecord,
  type RemoteEventRecord,
  type RemoteHouseholdSnapshot,
  type SyncedEventBundle,
  type SyncRemoteGateway,
} from './syncTypes';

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
const VALID_EVENT_STATUSES: readonly EventStatus[] = ['active', 'completed'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function assertHouseholdId(householdId: string): string {
  const trimmed = householdId.trim();
  if (!trimmed) {
    throw new ValidationError('INVALID_HOUSEHOLD_ID', 'Identificador da família inválido.');
  }
  return trimmed;
}

function toSqliteFlag(value: unknown): number {
  return value === true || value === 1 ? 1 : 0;
}

function parseRemoteCaregiver(raw: unknown): RemoteCaregiverRecord | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.display_name !== 'string' || !raw.display_name.trim()) return null;
  if (typeof raw.created_at !== 'string' || typeof raw.updated_at !== 'string') return null;

  return {
    id: raw.id.trim(),
    display_name: raw.display_name.trim(),
    created_at: normalizeUtcIso(raw.created_at),
    updated_at: normalizeUtcIso(raw.updated_at),
    deleted_at: normalizeNullableUtcIso(
      typeof raw.deleted_at === 'string' ? raw.deleted_at : null,
    ),
  };
}

function parseRemoteChild(raw: unknown): RemoteChildRecord | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.display_name !== 'string' || !raw.display_name.trim()) return null;
  if (typeof raw.reporting_timezone !== 'string' || !raw.reporting_timezone.trim()) return null;
  if (typeof raw.created_at !== 'string' || typeof raw.updated_at !== 'string') return null;

  const unitRaw = raw.preferred_volume_unit;
  const preferredUnit: VolumeUnit =
    typeof unitRaw === 'string' && VALID_VOLUME_UNITS.includes(unitRaw as VolumeUnit)
      ? (unitRaw as VolumeUnit)
      : 'ml';

  return {
    id: raw.id.trim(),
    display_name: raw.display_name.trim(),
    birth_date: typeof raw.birth_date === 'string' && raw.birth_date.trim() ? raw.birth_date.trim() : null,
    reporting_timezone: raw.reporting_timezone.trim(),
    preferred_volume_unit: preferredUnit,
    created_at: normalizeUtcIso(raw.created_at),
    updated_at: normalizeUtcIso(raw.updated_at),
    deleted_at: normalizeNullableUtcIso(
      typeof raw.deleted_at === 'string' ? raw.deleted_at : null,
    ),
  };
}

function parseRemoteChildPreference(raw: unknown): ChildPreferenceRow | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.child_id !== 'string' || !raw.child_id.trim()) return null;
  if (
    typeof raw.activity_code !== 'string' ||
    !VALID_ACTIVITIES.includes(raw.activity_code as ActivityCode)
  ) {
    return null;
  }
  const sortOrder = Number(raw.sort_order);
  if (!Number.isFinite(sortOrder)) return null;

  return {
    child_id: raw.child_id.trim(),
    activity_code: raw.activity_code as ActivityCode,
    is_visible: toSqliteFlag(raw.is_visible),
    is_pinned: toSqliteFlag(raw.is_pinned),
    sort_order: Math.trunc(sortOrder),
  };
}

function parseRemoteEvent(raw: unknown): RemoteEventRecord | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.child_id !== 'string' || !raw.child_id.trim()) return null;
  if (
    typeof raw.activity_code !== 'string' ||
    !VALID_ACTIVITIES.includes(raw.activity_code as ActivityCode)
  ) {
    return null;
  }
  if (
    typeof raw.status !== 'string' ||
    !VALID_EVENT_STATUSES.includes(raw.status as EventStatus)
  ) {
    return null;
  }
  if (typeof raw.start_at !== 'string') return null;
  if (typeof raw.created_at !== 'string' || typeof raw.updated_at !== 'string') return null;

  const revision = Number(raw.revision ?? 1);
  if (!Number.isFinite(revision) || revision < 1) return null;

  return {
    id: raw.id.trim(),
    child_id: raw.child_id.trim(),
    caregiver_id:
      typeof raw.caregiver_id === 'string' && raw.caregiver_id.trim()
        ? raw.caregiver_id.trim()
        : null,
    activity_code: raw.activity_code as ActivityCode,
    start_at: normalizeUtcIso(raw.start_at),
    end_at: normalizeNullableUtcIso(typeof raw.end_at === 'string' ? raw.end_at : null),
    status: raw.status as EventStatus,
    recorded_timezone:
      typeof raw.recorded_timezone === 'string' && raw.recorded_timezone.trim()
        ? raw.recorded_timezone.trim()
        : 'UTC',
    note: typeof raw.note === 'string' ? raw.note : null,
    revision: Math.trunc(revision),
    last_operation_id:
      typeof raw.last_operation_id === 'string' && raw.last_operation_id.trim()
        ? raw.last_operation_id.trim()
        : null,
    created_at: normalizeUtcIso(raw.created_at),
    updated_at: normalizeUtcIso(raw.updated_at),
    deleted_at: normalizeNullableUtcIso(
      typeof raw.deleted_at === 'string' ? raw.deleted_at : null,
    ),
  };
}

function parseRemoteSegment(raw: unknown): NursingSegmentRow | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.event_id !== 'string' || !raw.event_id.trim()) return null;
  if (typeof raw.side !== 'string' || !VALID_SIDES.includes(raw.side as NursingSide)) return null;
  if (typeof raw.start_at !== 'string') return null;
  const segmentIndex = Number(raw.segment_index);
  if (!Number.isFinite(segmentIndex) || segmentIndex < 0) return null;

  return {
    id: raw.id.trim(),
    event_id: raw.event_id.trim(),
    side: raw.side as NursingSide,
    segment_index: Math.trunc(segmentIndex),
    start_at: normalizeUtcIso(raw.start_at),
    end_at: normalizeNullableUtcIso(typeof raw.end_at === 'string' ? raw.end_at : null),
  };
}

function parseRemoteVolume(raw: unknown): VolumeEntryRow | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.event_id !== 'string' || !raw.event_id.trim()) return null;
  const amountMl = Number(raw.amount_ml);
  const enteredAmount = Number(raw.entered_amount);
  if (!Number.isFinite(amountMl) || amountMl < 0) return null;
  if (!Number.isFinite(enteredAmount) || enteredAmount < 0) return null;
  if (
    typeof raw.entered_unit !== 'string' ||
    !VALID_VOLUME_UNITS.includes(raw.entered_unit as VolumeUnit)
  ) {
    return null;
  }

  return {
    event_id: raw.event_id.trim(),
    amount_ml: amountMl,
    entered_amount: enteredAmount,
    entered_unit: raw.entered_unit as VolumeUnit,
  };
}

function parseRemoteDiaper(raw: unknown): DiaperEntryRow | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.event_id !== 'string' || !raw.event_id.trim()) return null;
  const isWet = toSqliteFlag(raw.is_wet);
  const isDirty = toSqliteFlag(raw.is_dirty);
  if (isWet === 0 && isDirty === 0) return null;

  return {
    event_id: raw.event_id.trim(),
    is_wet: isWet,
    is_dirty: isDirty,
  };
}

function parseRemoteConflictBundle(raw: unknown, fallbackEvent: EventRow): SyncedEventBundle {
  if (!isRecord(raw)) {
    return {
      event: fallbackEvent,
      segments: [],
      volume: null,
      diaper: null,
    };
  }

  const parsedEvent = parseRemoteEvent(raw.event ?? raw);
  const eventRow: EventRow = parsedEvent
    ? {
        id: parsedEvent.id,
        child_id: parsedEvent.child_id,
        caregiver_id: parsedEvent.caregiver_id,
        activity_code: parsedEvent.activity_code,
        start_at: parsedEvent.start_at,
        end_at: parsedEvent.end_at,
        status: parsedEvent.status,
        recorded_timezone: parsedEvent.recorded_timezone,
        note: parsedEvent.note,
        revision: parsedEvent.revision,
        last_operation_id: parsedEvent.last_operation_id,
        created_at: parsedEvent.created_at,
        updated_at: parsedEvent.updated_at,
      }
    : fallbackEvent;

  const segmentsRaw = Array.isArray(raw.segments) ? raw.segments : [];
  const segments = segmentsRaw
    .map(parseRemoteSegment)
    .filter((s): s is NursingSegmentRow => s !== null)
    .sort((a, b) => a.segment_index - b.segment_index);

  const volume = parseRemoteVolume(raw.volume);
  const diaper = parseRemoteDiaper(raw.diaper);
  const deletedAt = normalizeNullableUtcIso(
    typeof raw.deleted_at === 'string'
      ? raw.deleted_at
      : typeof raw.deletedAt === 'string'
        ? raw.deletedAt
        : parsedEvent?.deleted_at ?? null,
  );

  return {
    event: eventRow,
    segments,
    volume,
    diaper,
    deletedAt,
  };
}

export function createSupabaseSyncGateway(client: SupabaseClient): SyncRemoteGateway {
  return {
    async pushChild(householdId: string, child: ChildRow): Promise<void> {
      const hid = assertHouseholdId(householdId);
      const { error } = await client.from('children').upsert(
        {
          id: child.id,
          household_id: hid,
          display_name: child.display_name,
          birth_date: child.birth_date,
          reporting_timezone: child.reporting_timezone,
          preferred_volume_unit: child.preferred_volume_unit,
          created_at: normalizeUtcIso(child.created_at),
          updated_at: normalizeUtcIso(child.updated_at),
          deleted_at: null,
        },
        { onConflict: 'id' },
      );
      if (error) {
        throw error;
      }
    },

    async pushChildPreferences(
      householdId: string,
      childId: string,
      preferences: ChildPreferenceRow[],
    ): Promise<void> {
      const hid = assertHouseholdId(householdId);
      if (preferences.length === 0) return;

      const rows = preferences
        .filter((pref) => pref.child_id === childId)
        .map((pref) => ({
          household_id: hid,
          child_id: pref.child_id,
          activity_code: pref.activity_code,
          is_visible: pref.is_visible === 1,
          is_pinned: pref.is_pinned === 1,
          sort_order: pref.sort_order,
        }));

      if (rows.length === 0) return;

      const { error } = await client
        .from('child_preferences')
        .upsert(rows, { onConflict: 'child_id,activity_code' });
      if (error) {
        throw error;
      }
    },

    async pushCaregiver(
      householdId: string,
      caregiver: CaregiverRow,
      action: SyncOutboxAction,
    ): Promise<void> {
      const hid = assertHouseholdId(householdId);
      if (action === 'delete') {
        const deletedIso = new Date().toISOString();
        const { error } = await client
          .from('caregivers')
          .update({ deleted_at: deletedIso, updated_at: deletedIso })
          .eq('household_id', hid)
          .eq('id', caregiver.id);
        if (error) {
          throw error;
        }
        return;
      }

      const { error } = await client.from('caregivers').upsert(
        {
          id: caregiver.id,
          household_id: hid,
          display_name: caregiver.display_name,
          created_at: normalizeUtcIso(caregiver.created_at),
          updated_at: normalizeUtcIso(caregiver.updated_at),
          deleted_at: null,
        },
        { onConflict: 'id' },
      );
      if (error) {
        throw error;
      }
    },

    async pushEvent(
      householdId: string,
      input: PushEventInput,
    ): Promise<PushEventRemoteResult> {
      const hid = assertHouseholdId(householdId);

      const rpcArgs = {
        p_household_id: hid,
        p_operation_id: input.operationId,
        p_action: input.action,
        p_base_revision: input.baseRevision,
        p_force: input.force,
        p_event: {
          id: input.event.id,
          household_id: hid,
          child_id: input.event.child_id,
          caregiver_id: input.event.caregiver_id,
          activity_code: input.event.activity_code,
          start_at: normalizeUtcIso(input.event.start_at),
          end_at: normalizeNullableUtcIso(input.event.end_at),
          status: input.event.status,
          recorded_timezone: input.event.recorded_timezone,
          note: input.event.note,
          revision: input.event.revision,
          last_operation_id: input.operationId,
          created_at: normalizeUtcIso(input.event.created_at),
          updated_at: normalizeUtcIso(input.event.updated_at),
        },
        p_segments: input.segments.map((seg) => ({
          id: seg.id,
          event_id: seg.event_id,
          side: seg.side,
          segment_index: seg.segment_index,
          start_at: normalizeUtcIso(seg.start_at),
          end_at: normalizeNullableUtcIso(seg.end_at),
        })),
        p_volume: input.volume
          ? {
              event_id: input.volume.event_id,
              amount_ml: input.volume.amount_ml,
              entered_amount: input.volume.entered_amount,
              entered_unit: input.volume.entered_unit,
            }
          : null,
        p_diaper: input.diaper
          ? {
              event_id: input.diaper.event_id,
              is_wet: input.diaper.is_wet === 1,
              is_dirty: input.diaper.is_dirty === 1,
            }
          : null,
      };

      const { data, error } = await client.rpc('sync_push_event', rpcArgs);
      if (error) {
        throw error;
      }

      const payload = Array.isArray(data) ? data[0] : data;
      if (!isRecord(payload) || typeof payload.status !== 'string') {
        throw new Error('Resposta inválida do servidor ao sincronizar evento.');
      }

      if (payload.status === 'applied' || payload.status === 'duplicate') {
        const revision = Number(payload.revision ?? input.event.revision);
        return {
          status: payload.status,
          revision: Number.isFinite(revision) && revision >= 1 ? Math.trunc(revision) : input.event.revision,
          updatedAt:
            typeof payload.updated_at === 'string'
              ? normalizeUtcIso(payload.updated_at)
              : typeof payload.updatedAt === 'string'
                ? normalizeUtcIso(payload.updatedAt)
                : undefined,
        };
      }

      if (payload.status === 'conflict') {
        const remoteBundle = parseRemoteConflictBundle(
          payload.remote ?? payload.remote_payload,
          input.event,
        );
        const remoteRevRaw = Number(
          payload.remote_revision ?? payload.remoteRevision ?? remoteBundle.event.revision,
        );
        const remoteRevision =
          Number.isFinite(remoteRevRaw) && remoteRevRaw >= 1
            ? Math.trunc(remoteRevRaw)
            : remoteBundle.event.revision;
        return {
          status: 'conflict',
          remoteRevision,
          remote: remoteBundle,
        };
      }

      throw new Error('Status desconhecido retornado pelo servidor na sincronização.');
    },

    async pullHouseholdData(
      householdId: string,
      sinceIso: string | null,
    ): Promise<RemoteHouseholdSnapshot> {
      const hid = assertHouseholdId(householdId);
      const normalizedSince = sinceIso ? normalizeUtcIso(sinceIso) : null;
      const fetchedAt = new Date().toISOString();

      let caregiversQuery = client.from('caregivers').select('*').eq('household_id', hid);
      let childrenQuery = client.from('children').select('*').eq('household_id', hid);
      let eventsQuery = client.from('events').select('*').eq('household_id', hid);
      const prefsQuery = client.from('child_preferences').select('*').eq('household_id', hid);

      if (normalizedSince) {
        caregiversQuery = caregiversQuery.gte('updated_at', normalizedSince);
        childrenQuery = childrenQuery.gte('updated_at', normalizedSince);
        eventsQuery = eventsQuery.gte('updated_at', normalizedSince);
      } else {
        caregiversQuery = caregiversQuery.is('deleted_at', null);
        childrenQuery = childrenQuery.is('deleted_at', null);
        eventsQuery = eventsQuery.is('deleted_at', null);
      }

      const [caregiversRes, childrenRes, prefsRes, eventsRes] = await Promise.all([
        caregiversQuery.order('created_at', { ascending: true }),
        childrenQuery.order('created_at', { ascending: true }),
        prefsQuery.order('sort_order', { ascending: true }),
        eventsQuery.order('start_at', { ascending: true }),
      ]);

      if (caregiversRes.error) throw caregiversRes.error;
      if (childrenRes.error) throw childrenRes.error;
      if (prefsRes.error) throw prefsRes.error;
      if (eventsRes.error) throw eventsRes.error;

      const caregivers = (Array.isArray(caregiversRes.data) ? caregiversRes.data : [])
        .map(parseRemoteCaregiver)
        .filter((item): item is RemoteCaregiverRecord => item !== null);

      const children = (Array.isArray(childrenRes.data) ? childrenRes.data : [])
        .map(parseRemoteChild)
        .filter((item): item is RemoteChildRecord => item !== null);

      const childPreferences = (Array.isArray(prefsRes.data) ? prefsRes.data : [])
        .map(parseRemoteChildPreference)
        .filter((item): item is ChildPreferenceRow => item !== null);

      const events = (Array.isArray(eventsRes.data) ? eventsRes.data : [])
        .map(parseRemoteEvent)
        .filter((item): item is RemoteEventRecord => item !== null);

      const activeEventIds = events.filter((e) => !e.deleted_at).map((e) => e.id);
      const nursingSegments: NursingSegmentRow[] = [];
      const volumeEntries: VolumeEntryRow[] = [];
      const diaperEntries: DiaperEntryRow[] = [];

      for (let offset = 0; offset < activeEventIds.length; offset += 400) {
        const batchIds = activeEventIds.slice(offset, offset + 400);
        const [segRes, volRes, diaRes] = await Promise.all([
          client
            .from('nursing_segments')
            .select('*')
            .in('event_id', batchIds)
            .order('segment_index', { ascending: true }),
          client.from('volume_entries').select('*').in('event_id', batchIds),
          client.from('diaper_entries').select('*').in('event_id', batchIds),
        ]);

        if (segRes.error) throw segRes.error;
        if (volRes.error) throw volRes.error;
        if (diaRes.error) throw diaRes.error;

        for (const rawSeg of Array.isArray(segRes.data) ? segRes.data : []) {
          const parsed = parseRemoteSegment(rawSeg);
          if (parsed) nursingSegments.push(parsed);
        }
        for (const rawVol of Array.isArray(volRes.data) ? volRes.data : []) {
          const parsed = parseRemoteVolume(rawVol);
          if (parsed) volumeEntries.push(parsed);
        }
        for (const rawDia of Array.isArray(diaRes.data) ? diaRes.data : []) {
          const parsed = parseRemoteDiaper(rawDia);
          if (parsed) diaperEntries.push(parsed);
        }
      }

      return {
        fetchedAt,
        caregivers,
        children,
        childPreferences,
        events,
        nursingSegments,
        volumeEntries,
        diaperEntries,
      };
    },
  };
}

export function getDefaultSupabaseSyncGateway(): SyncRemoteGateway | null {
  const client = getSupabaseClient();
  if (!client) return null;
  return createSupabaseSyncGateway(client);
}

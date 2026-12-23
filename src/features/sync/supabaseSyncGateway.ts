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

export const DEFAULT_SYNC_TIMEOUT_MS = 15_000;
const CURSOR_OVERLAP_MS = 2_000;

export class SyncTimeoutError extends Error {
  readonly code = 'REQUEST_TIMEOUT';

  constructor(label: string, timeoutMs: number) {
    super(`Tempo limite excedido na sincronização (${label}, ${Math.ceil(timeoutMs / 1000)}s).`);
    this.name = 'SyncTimeoutError';
  }
}

class SupabaseSyncError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(
    message: string,
    options?: { name?: string; code?: string; status?: number },
  ) {
    super(message);
    this.name = options?.name || 'SupabaseSyncError';
    this.code = options?.code;
    this.status = options?.status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toNullableTrimmedString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function logDevSyncWarning(context: string, detail: unknown): void {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.warn('[Sync]', context, detail);
  }
}

function formatSupabaseError(error: unknown, fallback: string): Error {
  if (error instanceof SyncTimeoutError) {
    return error;
  }
  if (isRecord(error)) {
    const code = typeof error.code === 'string' && error.code.trim() ? error.code.trim() : undefined;
    const status = typeof error.status === 'number' ? error.status : undefined;
    const name = typeof error.name === 'string' && error.name.trim() ? error.name.trim() : undefined;
    const parts: string[] = [];
    if (code) parts.push(`[${code}]`);
    if (typeof error.message === 'string' && error.message.trim()) {
      parts.push(error.message.trim());
    }
    if (typeof error.details === 'string' && error.details.trim()) {
      parts.push(error.details.trim());
    }
    if (typeof error.hint === 'string' && error.hint.trim()) {
      parts.push(`Dica: ${error.hint.trim()}`);
    }
    const formatted = parts.join(' — ') || fallback;
    return new SupabaseSyncError(formatted, { name, code, status });
  }
  if (error instanceof Error) {
    return error;
  }
  return new Error(fallback);
}

function withGatewayTimeout<T>(
  operation: PromiseLike<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new SyncTimeoutError(label, timeoutMs));
    }, timeoutMs);

    Promise.resolve(operation).then(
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

export interface SupabaseSyncGatewayOptions {
  timeoutMs?: number;
}

export function createSupabaseSyncGateway(
  client: SupabaseClient,
  options?: SupabaseSyncGatewayOptions,
): SyncRemoteGateway {
  const timeoutMs =
    options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_SYNC_TIMEOUT_MS;

  return {
    async pushChild(householdId: string, child: ChildRow): Promise<void> {
      const hid = assertHouseholdId(householdId);
      const { error } = await withGatewayTimeout(
        client.from('children').upsert(
          {
            id: child.id.trim(),
            household_id: hid,
            display_name: child.display_name.trim(),
            birth_date: toNullableTrimmedString(child.birth_date),
            reporting_timezone: toNullableTrimmedString(child.reporting_timezone) ?? 'UTC',
            preferred_volume_unit: child.preferred_volume_unit,
            created_at: normalizeUtcIso(child.created_at),
            updated_at: normalizeUtcIso(child.updated_at),
            deleted_at: null,
          },
          { onConflict: 'id' },
        ),
        timeoutMs,
        'pushChild',
      );
      if (error) {
        const detailed = formatSupabaseError(error, 'Erro ao enviar perfil da criança.');
        logDevSyncWarning('pushChild falhou:', detailed.message);
        throw detailed;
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
          child_id: pref.child_id.trim(),
          activity_code: pref.activity_code,
          is_visible: pref.is_visible === 1,
          is_pinned: pref.is_pinned === 1,
          sort_order: Math.trunc(pref.sort_order),
        }));

      if (rows.length === 0) return;

      const { error } = await withGatewayTimeout(
        client
          .from('child_preferences')
          .upsert(rows, { onConflict: 'child_id,activity_code' }),
        timeoutMs,
        'pushChildPreferences',
      );
      if (error) {
        const detailed = formatSupabaseError(error, 'Erro ao enviar preferências da criança.');
        logDevSyncWarning('pushChildPreferences falhou:', detailed.message);
        throw detailed;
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
        const { error } = await withGatewayTimeout(
          client
            .from('caregivers')
            .update({ deleted_at: deletedIso, updated_at: deletedIso })
            .eq('household_id', hid)
            .eq('id', caregiver.id.trim()),
          timeoutMs,
          'pushCaregiver(delete)',
        );
        if (error) {
          const detailed = formatSupabaseError(error, 'Erro ao remover cuidador na nuvem.');
          logDevSyncWarning('pushCaregiver(delete) falhou:', detailed.message);
          throw detailed;
        }
        return;
      }

      const { error } = await withGatewayTimeout(
        client.from('caregivers').upsert(
          {
            id: caregiver.id.trim(),
            household_id: hid,
            display_name: caregiver.display_name.trim(),
            created_at: normalizeUtcIso(caregiver.created_at),
            updated_at: normalizeUtcIso(caregiver.updated_at),
            deleted_at: null,
          },
          { onConflict: 'id' },
        ),
        timeoutMs,
        'pushCaregiver(upsert)',
      );
      if (error) {
        const detailed = formatSupabaseError(error, 'Erro ao enviar cuidador para a nuvem.');
        logDevSyncWarning('pushCaregiver(upsert) falhou:', detailed.message);
        throw detailed;
      }
    },

    async pushEvent(
      householdId: string,
      input: PushEventInput,
    ): Promise<PushEventRemoteResult> {
      const hid = assertHouseholdId(householdId);

      const rpcArgs = {
        p_household_id: hid,
        p_operation_id: input.operationId.trim(),
        p_action: input.action,
        p_base_revision: input.baseRevision ?? null,
        p_force: Boolean(input.force),
        p_event: {
          id: input.event.id.trim(),
          child_id: input.event.child_id.trim(),
          caregiver_id: toNullableTrimmedString(input.event.caregiver_id),
          activity_code: input.event.activity_code,
          start_at: normalizeUtcIso(input.event.start_at),
          end_at: normalizeNullableUtcIso(input.event.end_at),
          status: input.event.status,
          recorded_timezone: toNullableTrimmedString(input.event.recorded_timezone) ?? 'UTC',
          note: toNullableTrimmedString(input.event.note),
          created_at: normalizeUtcIso(input.event.created_at),
          updated_at: normalizeUtcIso(input.event.updated_at),
        },
        p_segments: input.segments.map((seg) => ({
          id: seg.id.trim(),
          event_id: seg.event_id.trim(),
          side: seg.side,
          segment_index: Math.trunc(seg.segment_index),
          start_at: normalizeUtcIso(seg.start_at),
          end_at: normalizeNullableUtcIso(seg.end_at),
        })),
        p_volume: input.volume
          ? {
              event_id: input.volume.event_id.trim(),
              amount_ml: Number(input.volume.amount_ml),
              entered_amount: Number(input.volume.entered_amount),
              entered_unit: input.volume.entered_unit,
            }
          : null,
        p_diaper: input.diaper
          ? {
              event_id: input.diaper.event_id.trim(),
              is_wet: Boolean(input.diaper.is_wet),
              is_dirty: Boolean(input.diaper.is_dirty),
            }
          : null,
      };

      const { data, error } = await withGatewayTimeout(
        client.rpc('sync_push_event', rpcArgs),
        timeoutMs,
        'sync_push_event',
      );
      if (error) {
        const detailed = formatSupabaseError(error, 'Erro na RPC sync_push_event.');
        logDevSyncWarning('sync_push_event falhou:', detailed.message);
        throw detailed;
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
        const sinceWithOverlap = new Date(
          Math.max(0, Date.parse(normalizedSince) - CURSOR_OVERLAP_MS),
        ).toISOString();
        caregiversQuery = caregiversQuery.gte('updated_at', sinceWithOverlap);
        childrenQuery = childrenQuery.gte('updated_at', sinceWithOverlap);
        eventsQuery = eventsQuery.gte('updated_at', sinceWithOverlap);
      } else {
        caregiversQuery = caregiversQuery.is('deleted_at', null);
        childrenQuery = childrenQuery.is('deleted_at', null);
        eventsQuery = eventsQuery.is('deleted_at', null);
      }

      const [caregiversRes, childrenRes, prefsRes, eventsRes] = await withGatewayTimeout(
        Promise.all([
          caregiversQuery.order('created_at', { ascending: true }),
          childrenQuery.order('created_at', { ascending: true }),
          prefsQuery.order('sort_order', { ascending: true }),
          eventsQuery.order('start_at', { ascending: true }),
        ]),
        timeoutMs,
        'pullHouseholdData',
      );

      if (caregiversRes.error) {
        const detailed = formatSupabaseError(caregiversRes.error, 'Erro ao baixar cuidadores.');
        logDevSyncWarning('pullHouseholdData(caregivers) falhou:', detailed.message);
        throw detailed;
      }
      if (childrenRes.error) {
        const detailed = formatSupabaseError(childrenRes.error, 'Erro ao baixar crianças.');
        logDevSyncWarning('pullHouseholdData(children) falhou:', detailed.message);
        throw detailed;
      }
      if (prefsRes.error) {
        const detailed = formatSupabaseError(prefsRes.error, 'Erro ao baixar preferências.');
        logDevSyncWarning('pullHouseholdData(child_preferences) falhou:', detailed.message);
        throw detailed;
      }
      if (eventsRes.error) {
        const detailed = formatSupabaseError(eventsRes.error, 'Erro ao baixar eventos.');
        logDevSyncWarning('pullHouseholdData(events) falhou:', detailed.message);
        throw detailed;
      }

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
        const [segRes, volRes, diaRes] = await withGatewayTimeout(
          Promise.all([
            client
              .from('nursing_segments')
              .select('*')
              .in('event_id', batchIds)
              .order('segment_index', { ascending: true }),
            client.from('volume_entries').select('*').in('event_id', batchIds),
            client.from('diaper_entries').select('*').in('event_id', batchIds),
          ]),
          timeoutMs,
          'pullHouseholdData(details)',
        );

        if (segRes.error) {
          const detailed = formatSupabaseError(segRes.error, 'Erro ao baixar segmentos de mamada.');
          logDevSyncWarning('pullHouseholdData(nursing_segments) falhou:', detailed.message);
          throw detailed;
        }
        if (volRes.error) {
          const detailed = formatSupabaseError(volRes.error, 'Erro ao baixar volumes.');
          logDevSyncWarning('pullHouseholdData(volume_entries) falhou:', detailed.message);
          throw detailed;
        }
        if (diaRes.error) {
          const detailed = formatSupabaseError(diaRes.error, 'Erro ao baixar trocas de fralda.');
          logDevSyncWarning('pullHouseholdData(diaper_entries) falhou:', detailed.message);
          throw detailed;
        }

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

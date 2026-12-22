import type {
  ActivityCode,
  NursingSegmentRow,
  NursingSide,
  SyncConflictReason,
  VolumeUnit,
} from '@/db/types';
import { computeNursingDurations } from '@/features/logging/loggingService';
import {
  formatClockTime,
  formatDateInput,
  formatDuration,
  getLocalDateKey,
} from '@/features/time/timezone';
import { formatVolumeForDisplay } from '@/features/units/volume';
import { ptBR } from '@/i18n/ptBR';

export type SyncLifecycleState = 'idle' | 'syncing' | 'offline' | 'error';
export type SyncStatusTone = 'conflict' | 'pending' | 'offline' | 'error' | 'syncing' | 'synced';

export interface FormatSyncStatusInput {
  state: SyncLifecycleState;
  pendingCount: number;
  openConflictCount: number;
  lastSyncAt: string | null;
  nowIso?: string;
  timeZone?: string;
}

export interface FormattedSyncStatus {
  tone: SyncStatusTone;
  text: string;
  actionLabel?: string;
}

export interface ConflictPayloadDescription {
  title: string;
  timeLabel: string;
  detail: string;
  caregiverLabel: string;
  note: string | null;
  isDeleted: boolean;
}

const VALID_ACTIVITIES: readonly ActivityCode[] = [
  'bottle',
  'nursing',
  'diaper',
  'sleep',
  'pumping',
  'note',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isValidIso(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

export function formatSyncStatusLabel(input: FormatSyncStatusInput): FormattedSyncStatus {
  const { state, pendingCount, openConflictCount, lastSyncAt, timeZone } = input;

  if (openConflictCount > 0) {
    return {
      tone: 'conflict',
      text:
        openConflictCount === 1
          ? '1 conflito para resolver'
          : `${openConflictCount} conflitos para resolver`,
      actionLabel: 'Resolver',
    };
  }

  if (state === 'syncing' && pendingCount > 0) {
    return {
      tone: 'syncing',
      text:
        pendingCount === 1
          ? 'Sincronizando 1 pendência…'
          : `Sincronizando ${pendingCount} pendências…`,
    };
  }

  if (pendingCount > 0) {
    const countLabel =
      pendingCount === 1 ? '1 registro pendente' : `${pendingCount} registros pendentes`;
    if (state === 'error') {
      return {
        tone: 'pending',
        text: `${countLabel} · Erro ao sincronizar`,
        actionLabel: 'Tentar',
      };
    }
    return {
      tone: 'pending',
      text:
        state === 'offline'
          ? `${countLabel} · Offline`
          : `${countLabel} · Toque para enviar`,
      actionLabel: 'Enviar',
    };
  }

  if (state === 'error') {
    return {
      tone: 'error',
      text: 'Erro ao sincronizar · Salvo neste celular',
      actionLabel: 'Tentar',
    };
  }

  if (state === 'offline') {
    return {
      tone: 'offline',
      text: 'Sem internet · Salvo neste celular',
      actionLabel: 'Tentar',
    };
  }

  if (state === 'syncing') {
    return {
      tone: 'syncing',
      text: 'Sincronizando…',
    };
  }

  if (isValidIso(lastSyncAt)) {
    const clock = formatClockTime(lastSyncAt, timeZone?.trim() || 'UTC');
    return {
      tone: 'synced',
      text: `Sincronizado às ${clock}`,
    };
  }

  return {
    tone: 'synced',
    text: 'Sincronizado',
  };
}

export function formatConflictReasonLabel(reason: SyncConflictReason): string {
  if (reason === 'competing_active_timer') {
    return 'Cronômetro iniciado nos dois celulares';
  }
  return 'Editado nos dois celulares ao mesmo tempo';
}

export function extractConflictChildId(payloadJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (!isRecord(parsed)) return null;
    const ev = isRecord(parsed.event) ? parsed.event : parsed;
    return typeof ev.child_id === 'string' && ev.child_id.trim() ? ev.child_id.trim() : null;
  } catch {
    return null;
  }
}

function parseSafeSegments(rawSegments: unknown, fallbackEventId: string): NursingSegmentRow[] {
  if (!Array.isArray(rawSegments)) return [];
  const list: NursingSegmentRow[] = [];
  for (const item of rawSegments) {
    if (!isRecord(item)) continue;
    const side = item.side === 'left' || item.side === 'right' ? (item.side as NursingSide) : null;
    if (!side || !isValidIso(item.start_at)) continue;
    list.push({
      id: typeof item.id === 'string' ? item.id : `seg-${list.length}`,
      event_id: typeof item.event_id === 'string' ? item.event_id : fallbackEventId,
      side,
      segment_index: typeof item.segment_index === 'number' ? item.segment_index : list.length,
      start_at: item.start_at,
      end_at: isValidIso(item.end_at) ? item.end_at : null,
    });
  }
  return list.sort((a, b) => a.segment_index - b.segment_index);
}

export function describeConflictPayload(
  payloadJson: string,
  timeZone: string,
  preferredUnit: VolumeUnit,
  caregiverMap: Record<string, string>,
): ConflictPayloadDescription {
  const safeTz = timeZone?.trim() || 'UTC';
  const safeUnit: VolumeUnit = preferredUnit === 'fl_oz' ? 'fl_oz' : 'ml';

  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return {
      title: 'Registro indisponível',
      timeLabel: 'Horário indisponível',
      detail: 'Não foi possível ler os dados desta versão.',
      caregiverLabel: 'Não informado',
      note: null,
      isDeleted: false,
    };
  }

  if (!isRecord(parsed)) {
    return {
      title: 'Registro indisponível',
      timeLabel: 'Horário indisponível',
      detail: 'Não foi possível ler os dados desta versão.',
      caregiverLabel: 'Não informado',
      note: null,
      isDeleted: false,
    };
  }

  const eventRec = isRecord(parsed.event) ? parsed.event : parsed;
  const rawActivity = eventRec.activity_code;
  const activityCode: ActivityCode | null =
    typeof rawActivity === 'string' && VALID_ACTIVITIES.includes(rawActivity as ActivityCode)
      ? (rawActivity as ActivityCode)
      : null;

  const title = activityCode ? ptBR.activities[activityCode] : 'Registro';

  const isDeleted = Boolean(
    parsed.isDeleted === true ||
      (typeof parsed.deletedAt === 'string' && parsed.deletedAt.trim().length > 0) ||
      (typeof parsed.deleted_at === 'string' && parsed.deleted_at.trim().length > 0) ||
      (typeof eventRec.deleted_at === 'string' && eventRec.deleted_at.trim().length > 0),
  );

  let timeLabel = 'Horário indisponível';
  const startAt = isValidIso(eventRec.start_at) ? eventRec.start_at : null;
  const endAt = isValidIso(eventRec.end_at) ? eventRec.end_at : null;
  if (startAt) {
    const datePart = formatDateInput(getLocalDateKey(startAt, safeTz));
    const startClock = formatClockTime(startAt, safeTz);
    timeLabel = endAt
      ? `${datePart} · ${startClock} → ${formatClockTime(endAt, safeTz)}`
      : `${datePart} às ${startClock}`;
  }

  const caregiverId =
    typeof eventRec.caregiver_id === 'string' && eventRec.caregiver_id.trim()
      ? eventRec.caregiver_id.trim()
      : null;
  const caregiverLabel = caregiverId
    ? caregiverMap[caregiverId]?.trim() || 'Cuidador da família'
    : 'Não informado';

  const note =
    typeof eventRec.note === 'string' && eventRec.note.trim().length > 0
      ? eventRec.note.trim()
      : null;

  if (isDeleted) {
    return {
      title,
      timeLabel,
      detail: 'Registro excluído',
      caregiverLabel,
      note,
      isDeleted: true,
    };
  }

  let detail = title;
  if (activityCode === 'bottle' || activityCode === 'pumping') {
    const vol = isRecord(parsed.volume) ? parsed.volume : null;
    const amountMl = vol && typeof vol.amount_ml === 'number' ? vol.amount_ml : null;
    if (amountMl !== null && Number.isFinite(amountMl) && amountMl >= 0) {
      const enteredAmount =
        vol && typeof vol.entered_amount === 'number' && Number.isFinite(vol.entered_amount)
          ? vol.entered_amount
          : undefined;
      const enteredUnit =
        vol && (vol.entered_unit === 'ml' || vol.entered_unit === 'fl_oz')
          ? (vol.entered_unit as VolumeUnit)
          : undefined;
      detail = formatVolumeForDisplay(
        { amountMl, enteredAmount, enteredUnit },
        safeUnit,
      );
    } else {
      detail = 'Volume não informado';
    }
  } else if (activityCode === 'diaper') {
    const dia = isRecord(parsed.diaper) ? parsed.diaper : null;
    const wet = dia ? dia.is_wet === 1 || dia.is_wet === true : false;
    const dirty = dia ? dia.is_dirty === 1 || dia.is_dirty === true : false;
    if (wet && dirty) {
      detail = ptBR.diaperTypes.both;
    } else if (wet) {
      detail = ptBR.diaperTypes.wet;
    } else if (dirty) {
      detail = ptBR.diaperTypes.dirty;
    } else {
      detail = 'Troca de fralda';
    }
  } else if (activityCode === 'sleep') {
    if (eventRec.status === 'active' || !endAt || !startAt) {
      detail = 'Cronômetro de sono em andamento';
    } else {
      const durMs = Math.max(0, Date.parse(endAt) - Date.parse(startAt));
      detail = `Duração: ${formatDuration(durMs)}`;
    }
  } else if (activityCode === 'nursing') {
    const eventId = typeof eventRec.id === 'string' ? eventRec.id : 'nursing';
    const segments = parseSafeSegments(parsed.segments, eventId);
    if (eventRec.status === 'active') {
      const openSide = segments.find((s) => s.end_at === null)?.side;
      detail = openSide
        ? `Mamada em andamento (lado ${ptBR.sides[openSide].toLowerCase()})`
        : 'Mamada em andamento';
    } else if (segments.length > 0) {
      const refNow = endAt ?? startAt ?? new Date().toISOString();
      const dur = computeNursingDurations(segments, refNow);
      const parts = [`Total: ${formatDuration(dur.totalMs)}`];
      if (dur.leftMs > 0) parts.push(`E: ${formatDuration(dur.leftMs)}`);
      if (dur.rightMs > 0) parts.push(`D: ${formatDuration(dur.rightMs)}`);
      detail = parts.join(' · ');
    } else if (startAt && endAt) {
      detail = `Duração: ${formatDuration(Math.max(0, Date.parse(endAt) - Date.parse(startAt)))}`;
    } else {
      detail = 'Mamada registrada';
    }
  } else if (activityCode === 'note') {
    detail = note ?? 'Anotação';
  }

  return {
    title,
    timeLabel,
    detail,
    caregiverLabel,
    note,
    isDeleted: false,
  };
}

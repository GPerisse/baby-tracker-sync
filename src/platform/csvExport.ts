import { ptBR } from '@/i18n/ptBR';
import type { SqliteExecutor } from '@/db/types';
import { getChildById } from '@/features/children/childrenService';
import { getEventsStartingInRange, type HydratedEvent } from '@/features/history/historyService';
import { computeNursingDurations } from '@/features/logging/loggingService';
import {
  formatDateInput,
  getLocalDayBoundsUtc,
  getLocalTimeParts,
} from '@/features/time/timezone';
import { formatNumericValue } from '@/features/units/volume';

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  // Keep user-entered text literal when opened in a spreadsheet.
  const str = typeof value === 'string' && /^\s*[=+@-]/.test(value) ? "'" + value : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_HEADERS = [
  'event_id',
  'child_name',
  'activity',
  'status',
  'start_utc',
  'end_utc',
  'local_date',
  'local_start_time',
  'local_end_time',
  'timezone',
  'duration_minutes',
  'nursing_left_minutes',
  'nursing_right_minutes',
  'last_nursing_side',
  'volume_entered',
  'volume_unit',
  'volume_ml',
  'diaper_type',
  'caregiver',
  'note',
];

const PT_BR_HEADERS = [
  'ID do registro', 'Criança', 'Atividade', 'Situação', 'Início (UTC)', 'Término (UTC)',
  'Data local', 'Hora de início', 'Hora de término', 'Fuso horário', 'Duração (min)',
  'Lado esquerdo (min)', 'Lado direito (min)', 'Último lado', 'Volume informado',
  'Unidade', 'Volume (mL)', 'Fralda', 'Cuidador', 'Anotação',
];

export function formatEventsAsCsv(
  childName: string,
  timeZone: string,
  events: HydratedEvent[],
  nowIso: string = new Date().toISOString(),
  locale?: 'pt-BR',
): string {
  const localized = locale === 'pt-BR';
  const lines = [(localized ? PT_BR_HEADERS : CSV_HEADERS).join(',')];

  for (const item of events) {
    const ev = item.event;
    const startParts = getLocalTimeParts(ev.start_at, timeZone);
    const endParts = ev.end_at ? getLocalTimeParts(ev.end_at, timeZone) : null;

    let durationMinutes: string | number = '';
    let leftMinutes: string | number = '';
    let rightMinutes: string | number = '';
    let lastSide = '';

    if (ev.activity_code === 'sleep' && ev.end_at) {
      durationMinutes = Math.round((Date.parse(ev.end_at) - Date.parse(ev.start_at)) / 60_000);
    } else if (ev.activity_code === 'nursing') {
      const dur = computeNursingDurations(item.segments, ev.end_at ?? nowIso);
      durationMinutes = Math.round(dur.totalMs / 60_000);
      leftMinutes = Math.round(dur.leftMs / 60_000);
      rightMinutes = Math.round(dur.rightMs / 60_000);
      lastSide = dur.lastSide ? (localized ? ptBR.sides[dur.lastSide] : dur.lastSide) : '';
    }

    let diaperType: keyof typeof ptBR.diaperTypes | '' = '';
    if (item.diaper) {
      if (item.diaper.is_wet === 1 && item.diaper.is_dirty === 1) diaperType = 'both';
      else if (item.diaper.is_wet === 1) diaperType = 'wet';
      else if (item.diaper.is_dirty === 1) diaperType = 'dirty';
    }

    const row = [
      ev.id,
      childName,
      localized ? ptBR.activities[ev.activity_code] : ev.activity_code,
      localized ? (ev.status === 'active' ? 'Em andamento' : 'Concluído') : ev.status,
      ev.start_at,
      ev.end_at ?? '',
      localized ? formatDateInput(startParts.dateKey) : startParts.dateKey,
      startParts.hhmm,
      endParts ? endParts.hhmm : '',
      timeZone,
      durationMinutes,
      leftMinutes,
      rightMinutes,
      lastSide,
      item.volume && localized ? String(item.volume.entered_amount).replace('.', ',') : item.volume?.entered_amount ?? '',
      item.volume ? (localized ? ptBR.units[item.volume.entered_unit] : item.volume.entered_unit) : '',
      item.volume ? formatNumericValue(item.volume.amount_ml, 1, locale ?? 'en-US') : '',
      localized && diaperType ? ptBR.diaperTypes[diaperType] : diaperType,
      item.caregiverName ?? '',
      ev.note ?? '',
    ].map(csvEscape);

    lines.push(row.join(','));
  }

  return `${lines.join('\r\n')}\r\n`;
}

export async function generateScopedChildCsv(
  db: SqliteExecutor,
  input: {
    childId: string;
    startDateKey: string;
    endDateKey: string;
    nowIso?: string;
    locale?: 'pt-BR';
  },
): Promise<{ csv: string; rowCount: number; childName: string }> {
  const child = await getChildById(db, input.childId);
  if (!child) {
    throw new Error('Criança não encontrada.');
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const { startIso } = getLocalDayBoundsUtc(input.startDateKey, child.reporting_timezone);
  const { endIso } = getLocalDayBoundsUtc(input.endDateKey, child.reporting_timezone);
  if (startIso >= endIso) {
    throw new Error('A data final deve ser igual ou posterior à data inicial.');
  }
  const collected = await getEventsStartingInRange(db, child.id, startIso, endIso);
  const csv = formatEventsAsCsv(child.display_name, child.reporting_timezone, collected, nowIso, input.locale);
  return { csv, rowCount: collected.length, childName: child.display_name };
}

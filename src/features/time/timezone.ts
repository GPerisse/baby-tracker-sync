import { APP_LOCALE } from '@/i18n';
import { ValidationError } from '@/features/common/errors';

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateKey: string; // YYYY-MM-DD
  hhmm: string; // HH:MM
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function getDeviceTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function getLocalTimeParts(utcIso: string, timeZone: string): LocalDateTimeParts {
  const date = new Date(utcIso);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  const year = map.year;
  const month = map.month;
  const day = map.day;
  const hour = map.hour === 24 ? 0 : map.hour;
  const minute = map.minute;
  const second = map.second;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
    hhmm: `${pad2(hour)}:${pad2(minute)}`,
  };
}

export function getLocalDateKey(utcIso: string, timeZone: string): string {
  return getLocalTimeParts(utcIso, timeZone).dateKey;
}

export function subtractMinutesToLocalParts(
  baseIso: string,
  minutes: number,
  timeZone: string,
): LocalDateTimeParts {
  const baseMs = Date.parse(baseIso);
  if (!Number.isFinite(baseMs) || !Number.isFinite(minutes)) {
    throw new ValidationError('INVALID_TIME', 'Horário base inválido.');
  }
  const shiftedIso = new Date(baseMs - minutes * 60_000).toISOString();
  return getLocalTimeParts(shiftedIso, timeZone);
}

// Keep civil dates independent of the device's time zone while editing.
export function formatDateInput(value: string): string {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
}

export function dateInputToKey(value: string): string {
  return value.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1');
}

export function parseDateKey(dateKey: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    throw new ValidationError('INVALID_DATE', 'Digite a data no formato DD/MM/AAAA.');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new ValidationError('INVALID_DATE', 'Digite uma data válida no formato DD/MM/AAAA.');
  }
  return { year, month, day };
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const { year, month, day } = parseDateKey(dateKey);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return `${utc.getUTCFullYear()}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}`;
}

/**
 * Resolves a local wall-clock dateKey + HH:MM in `timeZone` to a UTC epoch ms.
 * Handles DST transitions by converging on the exact wall-clock instant.
 */
export function localWallClockToUtcMs(
  dateKey: string,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const { year, month, day } = parseDateKey(dateKey);
  const targetUtcLike = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  let guess = targetUtcLike;
  for (let i = 0; i < 4; i += 1) {
    const parts = getLocalTimeParts(new Date(guess).toISOString(), timeZone);
    const actualUtcLike = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      0,
    );
    const diff = targetUtcLike - actualUtcLike;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function localDateAndTimeToUtcIso(
  dateKey: string,
  hhmm: string,
  timeZone: string,
): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) {
    throw new ValidationError('INVALID_TIME', 'Digite a hora no formato HH:MM (24 horas).');
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new ValidationError('INVALID_TIME', 'Digite uma hora entre 00:00 e 23:59.');
  }
  const iso = new Date(localWallClockToUtcMs(dateKey, hour, minute, timeZone)).toISOString();
  const actual = getLocalTimeParts(iso, timeZone);
  if (actual.dateKey !== dateKey || actual.hour !== hour || actual.minute !== minute) {
    throw new ValidationError('INVALID_TIME', 'Esse horário não existe no fuso local. Escolha outro.');
  }
  return iso;
}

// The editor displays minutes. Keep exact timestamps and DST offsets for unchanged fields.
export function resolveEditedTime(original: string, dateKey: string, hhmm: string, zone: string): string {
  const parts = getLocalTimeParts(original, zone);
  if (parts.dateKey === dateKey && parts.hhmm === hhmm) return original;
  return localDateAndTimeToUtcIso(dateKey, hhmm, zone);
}

export function getLocalDayBoundsUtc(
  dateKey: string,
  timeZone: string,
): { startMs: number; endMs: number; startIso: string; endIso: string } {
  const startMs = localWallClockToUtcMs(dateKey, 0, 0, timeZone);
  const nextKey = shiftDateKey(dateKey, 1);
  const endMs = localWallClockToUtcMs(nextKey, 0, 0, timeZone);
  return {
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export function splitIntervalByLocalDays(
  startIso: string,
  endIso: string,
  timeZone: string,
): Array<{ dateKey: string; durationMs: number }> {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return [];
  }

  const slices: Array<{ dateKey: string; durationMs: number }> = [];
  let cursorMs = startMs;
  let dateKey = getLocalDateKey(new Date(cursorMs).toISOString(), timeZone);

  while (cursorMs < endMs) {
    const { endMs: dayEndMs } = getLocalDayBoundsUtc(dateKey, timeZone);
    const sliceEnd = Math.min(endMs, dayEndMs);
    if (sliceEnd > cursorMs) {
      slices.push({ dateKey, durationMs: sliceEnd - cursorMs });
    }
    cursorMs = sliceEnd;
    dateKey = shiftDateKey(dateKey, 1);
  }

  return slices;
}

export function formatDuration(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const totalMinutes = Math.floor(clamped / 60_000);
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (minutes === 0) {
    return `${hours} h`;
  }
  return `${hours} h ${minutes} min`;
}

export function formatTimerClock(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function formatClockTime(utcIso: string, timeZone: string, locale?: string): string {
  try {
    return new Intl.DateTimeFormat(locale ?? APP_LOCALE, {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(utcIso));
  } catch {
    return getLocalTimeParts(utcIso, timeZone).hhmm;
  }
}

export function formatShortDate(dateKey: string, timeZone: string, locale?: string): string {
  const noonMs = localWallClockToUtcMs(dateKey, 12, 0, timeZone);
  try {
    return new Intl.DateTimeFormat(locale ?? APP_LOCALE, {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(new Date(noonMs));
  } catch {
    return formatDateInput(dateKey);
  }
}

export function formatRelativeTime(targetIso: string, nowIso: string): string {
  const diffMs = Math.max(0, Date.parse(nowIso) - Date.parse(targetIso));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Agora mesmo';
  if (mins < 60) return `Há ${mins} min`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) {
    return remMins > 0 ? `Há ${hrs} h e ${remMins} min` : `Há ${hrs} h`;
  }
  const days = Math.floor(hrs / 24);
  return days === 1 ? 'Há 1 dia' : `Há ${days} dias`;
}

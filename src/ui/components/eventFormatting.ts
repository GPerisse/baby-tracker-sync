import { ptBR } from '@/i18n/ptBR';
import type { ActivityCode, VolumeUnit } from '@/db/types';
import type { HydratedEvent } from '@/features/history/historyService';
import { computeNursingDurations } from '@/features/logging/loggingService';
import { formatClockTime, formatDuration } from '@/features/time/timezone';
import { formatVolumeForDisplay } from '@/features/units/volume';

export function getActivityTitle(code: ActivityCode): string {
  return ptBR.activities[code];
}

export function formatEventHeadline(
  item: HydratedEvent,
  preferredUnit: VolumeUnit,
  nowIso: string,
): string {
  const ev = item.event;
  if (ev.activity_code === 'sleep') {
    if (ev.status === 'active') return 'Início do sono';
    const durMs = ev.end_at ? Date.parse(ev.end_at) - Date.parse(ev.start_at) : 0;
    return `Sono · ${formatDuration(durMs)}`;
  }

  if (ev.activity_code === 'nursing') {
    const dur = computeNursingDurations(item.segments, ev.end_at ?? nowIso);
    const sideLabel = dur.lastSide ? `Último lado: ${ptBR.sides[dur.lastSide].toLowerCase()}` : '';
    if (ev.status === 'active') {
      return `Mamando (lado ${ptBR.sides[dur.openSegment?.side ?? 'left'].toLowerCase()}) · ${formatDuration(dur.totalMs)}`;
    }
    const parts = [`Mamada · ${formatDuration(dur.totalMs)}`];
    if (dur.leftMs > 0 && dur.rightMs > 0) {
      parts.push(`E: ${formatDuration(dur.leftMs)} / D: ${formatDuration(dur.rightMs)}`);
    }
    if (sideLabel) parts.push(sideLabel);
    return parts.join(' · ');
  }

  if ((ev.activity_code === 'bottle' || ev.activity_code === 'pumping') && item.volume) {
    const label = ev.activity_code === 'bottle' ? 'Mamadeira' : 'Leite extraído';
    const vol = formatVolumeForDisplay(
      {
        amountMl: item.volume.amount_ml,
        enteredAmount: item.volume.entered_amount,
        enteredUnit: item.volume.entered_unit,
      },
      preferredUnit,
    );
    return `${label} · ${vol}`;
  }

  if (ev.activity_code === 'diaper' && item.diaper) {
    if (item.diaper.is_wet === 1 && item.diaper.is_dirty === 1) return 'Fralda · Xixi e cocô';
    if (item.diaper.is_wet === 1) return 'Fralda · Xixi';
    return 'Fralda · Cocô';
  }

  if (ev.activity_code === 'note') {
    return ev.note?.trim() || 'Anotação';
  }

  return getActivityTitle(ev.activity_code);
}

export function formatLastFeedSummary(
  item: HydratedEvent,
  timeZone: string,
  preferredUnit: VolumeUnit,
  nowIso: string,
): string {
  const clock = formatClockTime(item.event.start_at, timeZone);
  if (item.event.activity_code === 'bottle' && item.volume) {
    const vol = formatVolumeForDisplay(
      {
        amountMl: item.volume.amount_ml,
        enteredAmount: item.volume.entered_amount,
        enteredUnit: item.volume.entered_unit,
      },
      preferredUnit,
    );
    return `${clock} · Mamadeira · ${vol}`;
  }
  if (item.event.activity_code === 'nursing') {
    const dur = computeNursingDurations(item.segments, item.event.end_at ?? nowIso);
    const sideText =
      dur.lastSide === 'right'
        ? 'Último lado: direito'
        : dur.lastSide === 'left'
          ? 'Último lado: esquerdo'
          : formatDuration(dur.totalMs);
    return `${clock} · Mamada · ${sideText}`;
  }
  return clock;
}

export function formatLastDiaperSummary(
  item: HydratedEvent,
  timeZone: string,
): string {
  const clock = formatClockTime(item.event.start_at, timeZone);
  if (!item.diaper) return clock;
  const kind =
    item.diaper.is_wet === 1 && item.diaper.is_dirty === 1
      ? 'Xixi e cocô'
      : item.diaper.is_wet === 1
        ? 'Xixi'
        : 'Cocô';
  return `${clock} · ${kind}`;
}

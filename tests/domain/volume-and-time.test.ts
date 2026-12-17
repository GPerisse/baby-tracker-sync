import { describe, expect, it } from 'vitest';
import {
  dateInputToKey,
  formatDateInput,
  getLocalDateKey,
  getLocalDayBoundsUtc,
  localDateAndTimeToUtcIso,
  splitIntervalByLocalDays,
  resolveEditedTime,
} from '@/features/time/timezone';
import {
  formatVolumeForDisplay,
  parseLocaleNumber,
  toCanonicalMl,
} from '@/features/units/volume';

describe('Brazilian date entry', () => {
  it('round-trips day-first dates without altering an unfinished input', () => {
    expect(formatDateInput('2028-02-29')).toBe('29/02/2028');
    expect(dateInputToKey('29/02/2028')).toBe('2028-02-29');
    expect(dateInputToKey('29/02/')).toBe('29/02/');
  });
});

describe('volume conversions and round-trips', () => {
  it('round-trips entered fl oz without drift and converts to mL cleanly', () => {
    const ml = toCanonicalMl(4, 'fl_oz');
    expect(ml).toBeCloseTo(118.294, 2);

    expect(
      formatVolumeForDisplay(
        { amountMl: ml, enteredAmount: 4, enteredUnit: 'fl_oz' },
        'fl_oz',
        'en-US',
      ),
    ).toBe('4 fl oz');

    expect(
      formatVolumeForDisplay(
        { amountMl: ml, enteredAmount: 4, enteredUnit: 'fl_oz' },
        'ml',
        'en-US',
      ),
    ).toBe('118 mL');
  });

  it('parses both dot and comma decimal separators', () => {
    expect(parseLocaleNumber('3.5')).toBe(3.5);
    expect(parseLocaleNumber('3,5')).toBe(3.5);
    expect(parseLocaleNumber('1.234,5')).toBe(1234.5);
    expect(parseLocaleNumber('1,234.5')).toBe(1234.5);
    expect(parseLocaleNumber('1,23.4')).toBeNull();
    expect(formatVolumeForDisplay({ amountMl: toCanonicalMl(3.5, 'fl_oz') }, 'fl_oz')).toBe('3,5 fl oz');
    expect(parseLocaleNumber('0')).toBe(0);
    expect(parseLocaleNumber('abc')).toBeNull();
  });
});

describe('timezone day boundaries, midnight splitting, and DST', () => {
  it('rejects impossible dates and skipped local times instead of moving the entry', () => {
    const zone = 'America/New_York';
    expect(() => localDateAndTimeToUtcIso('2026-02-29', '09:00', zone)).toThrow(/data válida/);
    expect(() => localDateAndTimeToUtcIso('2026-03-08', '02:30', zone)).toThrow(/fuso local/);
    expect(localDateAndTimeToUtcIso('2028-02-29', '09:00', zone)).toBe('2028-02-29T14:00:00.000Z');
  });

  it('keeps sub-minute precision and the second fall-back hour during note edits', () => {
    const secondHour = '2026-11-01T06:30:52.321Z';
    expect(resolveEditedTime(secondHour, '2026-11-01', '01:30', 'America/New_York')).toBe(secondHour);
  });

  it('splits an overnight sleep across local midnight', () => {
    const tz = 'America/New_York';
    // 2026-10-10 22:30 -> 2026-10-11 06:15 (EDT, UTC-4)
    const startIso = localDateAndTimeToUtcIso('2026-10-10', '22:30', tz);
    const endIso = localDateAndTimeToUtcIso('2026-10-11', '06:15', tz);

    const slices = splitIntervalByLocalDays(startIso, endIso, tz);
    expect(slices).toEqual([
      { dateKey: '2026-10-10', durationMs: 90 * 60_000 },
      { dateKey: '2026-10-11', durationMs: 375 * 60_000 },
    ]);
  });

  it('handles spring-forward 23-hour day and fall-back 25-hour day in America/New_York', () => {
    const tz = 'America/New_York';
    // 2026-03-08 is US Spring Forward (23 hours)
    const spring = getLocalDayBoundsUtc('2026-03-08', tz);
    expect((spring.endMs - spring.startMs) / 3_600_000).toBe(23);

    // 2026-11-01 is US Fall Back (25 hours)
    const fall = getLocalDayBoundsUtc('2026-11-01', tz);
    expect((fall.endMs - fall.startMs) / 3_600_000).toBe(25);

    const lateNight = localDateAndTimeToUtcIso('2026-11-01', '23:30', tz);
    expect(getLocalDateKey(lateNight, tz)).toBe('2026-11-01');
  });
});

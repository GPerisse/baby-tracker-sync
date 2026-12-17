import { describe, expect, it } from 'vitest';
import {
  dateInputToKey,
  formatDateInput,
  getLocalDateKey,
  getLocalDayBoundsUtc,
  localDateAndTimeToUtcIso,
  splitIntervalByLocalDays,
  resolveEditedTime,
  subtractMinutesToLocalParts,
} from '@/features/time/timezone';
import {
  buildBottleQuickAmounts,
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

  it('builds bottle quick amounts with converted last volume or highlights matching preset', () => {
    expect(buildBottleQuickAmounts('ml').map((o) => o.label)).toEqual([
      '60 mL',
      '90 mL',
      '120 mL',
      '150 mL',
    ]);
    expect(buildBottleQuickAmounts('fl_oz').map((o) => o.label)).toEqual([
      '2 fl oz',
      '3 fl oz',
      '4 fl oz',
      '5 fl oz',
    ]);

    const withCustomMl = buildBottleQuickAmounts('ml', {
      amount_ml: 80,
      entered_amount: 80,
      entered_unit: 'ml',
    });
    expect(withCustomMl[0]).toEqual({
      label: 'Última: 80 mL',
      amount: 80,
      emphasized: true,
    });
    expect(withCustomMl).toHaveLength(5);

    const withMatchingPreset = buildBottleQuickAmounts('ml', {
      amount_ml: 120,
      entered_amount: 120,
      entered_unit: 'ml',
    });
    expect(withMatchingPreset).toHaveLength(4);
    expect(withMatchingPreset.find((o) => o.amount === 120)?.emphasized).toBe(true);

    const convertedFromFlOz = buildBottleQuickAmounts('ml', {
      amount_ml: toCanonicalMl(4, 'fl_oz'),
      entered_amount: 4,
      entered_unit: 'fl_oz',
    });
    expect(convertedFromFlOz[0]).toEqual({
      label: 'Última: 118 mL',
      amount: 118,
      emphasized: true,
    });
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

  it('subtracts minutes into local date and time parts including midnight and year rollover', () => {
    const tz = 'America/Sao_Paulo';
    const sameDayBase = localDateAndTimeToUtcIso('2026-10-11', '02:20', tz);
    expect(subtractMinutesToLocalParts(sameDayBase, 5, tz)).toMatchObject({
      dateKey: '2026-10-11',
      hhmm: '02:15',
    });
    expect(subtractMinutesToLocalParts(sameDayBase, 15, tz)).toMatchObject({
      dateKey: '2026-10-11',
      hhmm: '02:05',
    });

    const afterMidnightBase = localDateAndTimeToUtcIso('2026-10-11', '00:10', tz);
    expect(subtractMinutesToLocalParts(afterMidnightBase, 15, tz)).toMatchObject({
      dateKey: '2026-10-10',
      hhmm: '23:55',
    });
    expect(subtractMinutesToLocalParts(afterMidnightBase, 30, tz)).toMatchObject({
      dateKey: '2026-10-10',
      hhmm: '23:40',
    });

    const newYearBase = localDateAndTimeToUtcIso('2027-01-01', '00:03', tz);
    expect(subtractMinutesToLocalParts(newYearBase, 5, tz)).toMatchObject({
      dateKey: '2026-12-31',
      hhmm: '23:58',
    });
  });
});

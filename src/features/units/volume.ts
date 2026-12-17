import { APP_LOCALE } from '@/i18n';
import type { VolumeUnit } from '@/db/types';

export const ML_PER_US_FL_OZ = 29.5735295625;

export function toCanonicalMl(amount: number, unit: VolumeUnit): number {
  if (!Number.isFinite(amount) || amount < 0) {
    throw new RangeError('O volume deve ser um número finito maior ou igual a zero.');
  }
  return unit === 'ml' ? amount : amount * ML_PER_US_FL_OZ;
}

export function mlToUnit(amountMl: number, unit: VolumeUnit): number {
  return unit === 'ml' ? amountMl : amountMl / ML_PER_US_FL_OZ;
}

export function parseLocaleNumber(raw: string): number | null {
  const trimmed = raw.trim().replace(/\s+/g, '');
  if (!trimmed) return null;
  let normalized = trimmed;
  if (trimmed.includes(',') && trimmed.includes('.')) {
    if (/^\d{1,3}(?:\.\d{3})+,\d+$/.test(trimmed)) {
      normalized = trimmed.replace(/\./g, '').replace(',', '.');
    } else if (/^\d{1,3}(?:,\d{3})+\.\d+$/.test(trimmed)) {
      normalized = trimmed.replace(/,/g, '');
    } else {
      return null;
    }
  } else {
    normalized = trimmed.replace(',', '.');
  }
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

export function formatNumericValue(value: number, maxDecimals: number, locale?: string): string {
  const rounded =
    maxDecimals === 0
      ? Math.round(value)
      : Math.round(value * Math.pow(10, maxDecimals)) / Math.pow(10, maxDecimals);
  try {
    return new Intl.NumberFormat(locale ?? APP_LOCALE, {
      useGrouping: false,
      minimumFractionDigits: 0,
      maximumFractionDigits: maxDecimals,
    }).format(rounded);
  } catch {
    return String(rounded);
  }
}

export function formatVolumeNumber(
  entry: { amountMl: number; enteredAmount?: number; enteredUnit?: VolumeUnit },
  targetUnit: VolumeUnit,
  locale?: string,
): string {
  if (
    entry.enteredUnit === targetUnit &&
    entry.enteredAmount !== undefined &&
    Number.isFinite(entry.enteredAmount)
  ) {
    return formatNumericValue(entry.enteredAmount, targetUnit === 'ml' ? 0 : 1, locale);
  }
  const converted = mlToUnit(entry.amountMl, targetUnit);
  return formatNumericValue(converted, targetUnit === 'ml' ? 0 : 1, locale);
}

export function formatVolumeForDisplay(
  entry: { amountMl: number; enteredAmount?: number; enteredUnit?: VolumeUnit },
  targetUnit: VolumeUnit,
  locale?: string,
): string {
  const numStr = formatVolumeNumber(entry, targetUnit, locale);
  return targetUnit === 'ml' ? `${numStr} mL` : `${numStr} fl oz`;
}

export interface QuickVolumeOption {
  label: string;
  amount: number;
  emphasized?: boolean;
}

const BOTTLE_PRESETS_ML = [60, 90, 120, 150] as const;
const BOTTLE_PRESETS_FL_OZ = [2, 3, 4, 5] as const;

export function buildBottleQuickAmounts(
  unit: VolumeUnit,
  lastBottle?: { amount_ml: number; entered_amount: number; entered_unit: VolumeUnit } | null,
): QuickVolumeOption[] {
  const unitSuffix = unit === 'ml' ? 'mL' : 'fl oz';
  const baseAmounts = unit === 'ml' ? BOTTLE_PRESETS_ML : BOTTLE_PRESETS_FL_OZ;

  let computedLast: number | null = null;
  if (lastBottle && lastBottle.amount_ml > 0) {
    if (lastBottle.entered_unit === unit && lastBottle.entered_amount > 0) {
      computedLast = Math.round(lastBottle.entered_amount * 100) / 100;
    } else {
      const converted = mlToUnit(lastBottle.amount_ml, unit);
      computedLast = unit === 'ml' ? Math.round(converted) : Math.round(converted * 10) / 10;
    }
    if (computedLast <= 0) {
      computedLast = null;
    }
  }

  const lastAmount = computedLast;
  const matchesPreset =
    lastAmount !== null && baseAmounts.some((preset) => Math.abs(preset - lastAmount) < 0.001);

  const options: QuickVolumeOption[] = baseAmounts.map((preset) => ({
    label: `${preset} ${unitSuffix}`,
    amount: preset,
    emphasized: matchesPreset && lastAmount !== null && Math.abs(preset - lastAmount) < 0.001,
  }));

  if (lastAmount !== null && !matchesPreset) {
    const formatted = formatNumericValue(lastAmount, 2);
    options.unshift({
      label: `Última: ${formatted} ${unitSuffix}`,
      amount: lastAmount,
      emphasized: true,
    });
  }

  return options;
}

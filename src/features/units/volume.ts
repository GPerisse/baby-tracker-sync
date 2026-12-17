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

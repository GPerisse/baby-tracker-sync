import React, { forwardRef } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { VolumeUnit } from '@/db/types';
import { formatNumericValue, parseLocaleNumber } from '@/features/units/volume';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

export interface QuickAmountOption {
  label: string;
  amount: number;
  emphasized?: boolean;
}

interface UnitAmountInputProps {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  unit: VolumeUnit;
  onChangeUnit: (unit: VolumeUnit) => void;
  quickAmounts?: QuickAmountOption[];
  error?: string | null;
  autoFocus?: boolean;
}

export const UnitAmountInput = forwardRef<React.ComponentRef<typeof TextInput>, UnitAmountInputProps>(
  function UnitAmountInput(
    { label, value, onChangeText, unit, onChangeUnit, quickAmounts, error, autoFocus },
    ref,
  ) {
    const { theme } = useTheme();
    const parsedValue = parseLocaleNumber(value);

    return (
      <View style={styles.container}>
        <Text style={[styles.label, { color: theme.text }]}>{label}</Text>
        <View style={styles.inputRow}>
          <TextInput
            ref={ref}
            value={value}
            onChangeText={onChangeText}
            keyboardType="decimal-pad"
            autoFocus={autoFocus}
            placeholder={unit === 'ml' ? 'Ex.: 90' : 'Ex.: 3,5'}
            placeholderTextColor={theme.textMuted}
            accessibilityLabel={`${label} em ${unit === 'ml' ? 'mililitros' : 'onças fluidas'}`}
            style={[
              styles.input,
              {
                backgroundColor: theme.surface,
                color: theme.text,
                borderColor: error ? theme.danger : theme.border,
              },
            ]}
          />

          <View style={[styles.unitToggle, { borderColor: theme.border, backgroundColor: theme.surfaceSubtle }]}>
            {(['ml', 'fl_oz'] as const).map((u) => {
              const selected = unit === u;
              return (
                <Pressable
                  key={u}
                  onPress={() => onChangeUnit(u)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={[
                    styles.unitBtn,
                    selected && { backgroundColor: theme.primary },
                  ]}
                >
                  <Text
                    style={[
                      styles.unitText,
                      { color: selected ? theme.primaryText : theme.text },
                    ]}
                  >
                    {u === 'ml' ? 'mL' : 'fl oz'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        {quickAmounts && quickAmounts.length > 0 ? (
          <View style={styles.quickGrid}>
            {quickAmounts.map((item) => {
              const selected =
                parsedValue !== null && Math.abs(parsedValue - item.amount) < 0.001;
              const highlighted = !selected && Boolean(item.emphasized);
              return (
                <Pressable
                  key={`${item.label}-${item.amount}`}
                  onPress={() => onChangeText(formatNumericValue(item.amount, 2, 'pt-BR'))}
                  accessibilityRole="button"
                  accessibilityLabel={
                    item.emphasized && !item.label.startsWith('Última')
                      ? `${item.label}, volume da última mamadeira`
                      : item.label
                  }
                  accessibilityState={{ selected }}
                  style={({ pressed }) => [
                    styles.quickBtn,
                    {
                      backgroundColor: selected
                        ? theme.primary
                        : highlighted
                          ? theme.peachBg
                          : pressed
                            ? theme.surfaceSubtle
                            : theme.surface,
                      borderColor: selected
                        ? theme.primary
                        : highlighted
                          ? theme.peach
                          : theme.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.quickBtnText,
                      {
                        color: selected ? theme.primaryText : theme.text,
                        fontFamily: selected || highlighted ? FONT_FAMILY.bold : FONT_FAMILY.medium,
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {error ? (
          <Text style={[styles.error, { color: theme.danger }]} accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    marginBottom: SPACING.md,
  },
  label: {
    ...TYPOGRAPHY.bodyMedium,
    marginBottom: 6,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  input: {
    flex: 1,
    minHeight: 52,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    fontSize: 20,
    fontFamily: FONT_FAMILY.bold,
    fontVariant: ['tabular-nums'],
  },
  unitToggle: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: 1,
    padding: 3,
    minHeight: 52,
    alignItems: 'center',
  },
  unitBtn: {
    minHeight: 44,
    minWidth: 54,
    paddingHorizontal: 12,
    borderRadius: 9,
    justifyContent: 'center',
    alignItems: 'center',
  },
  unitText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
  },
  quickBtn: {
    minHeight: 48,
    minWidth: 72,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  quickBtnText: {
    ...TYPOGRAPHY.caption,
    fontVariant: ['tabular-nums'],
  },
  error: {
    ...TYPOGRAPHY.caption,
    marginTop: 6,
  },
});

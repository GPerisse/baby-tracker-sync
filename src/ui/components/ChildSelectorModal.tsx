import { formatDateInput } from '@/features/time/timezone';
import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ChildRow } from '@/db/types';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface ChildSelectorModalProps {
  visible: boolean;
  childrenList: ChildRow[];
  selectedChildId: string | null;
  onSelectChild: (childId: string) => void;
  onAddChild: () => void;
  onClose: () => void;
}

export function ChildSelectorModal({
  visible,
  childrenList,
  selectedChildId,
  onSelectChild,
  onAddChild,
  onClose,
}: ChildSelectorModalProps) {
  const { theme } = useTheme();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} style={styles.backdrop} onPress={onClose}>
        <Pressable
          accessible={false}
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
          onPress={(e) => e.stopPropagation()}
        >
          <Text style={[styles.title, { color: theme.text }]}>Selecionar criança</Text>
          <ScrollView style={styles.list}>
            {childrenList.map((child) => {
              const isSelected = child.id === selectedChildId;
              return (
                <Pressable
                  key={child.id}
                  onPress={() => {
                    onSelectChild(child.id);
                    onClose();
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      backgroundColor: isSelected
                        ? theme.surfaceSubtle
                        : pressed
                          ? theme.surfaceSubtle
                          : 'transparent',
                      borderColor: isSelected ? theme.primary : theme.border,
                    },
                  ]}
                >
                  <View style={styles.rowText}>
                    <Text style={[styles.name, { color: theme.text }]}>
                      {child.display_name}
                    </Text>
                    <Text style={[styles.meta, { color: theme.textMuted }]}>
                      {child.preferred_volume_unit === 'ml' ? 'mL' : 'fl oz'}
                      {child.birth_date ? ` · Nascimento: ${formatDateInput(child.birth_date)}` : ''}
                    </Text>
                  </View>
                  {isSelected ? (
                    <Ionicons name="checkmark-circle" size={22} color={theme.primary} />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable
              onPress={() => {
                onClose();
                onAddChild();
              }}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.addBtn,
                {
                  backgroundColor: pressed ? theme.surfaceSubtle : theme.background,
                  borderColor: theme.border,
                },
              ]}
            >
              <Ionicons name="add" size={20} color={theme.primary} />
              <Text style={[styles.addText, { color: theme.primary }]}>Adicionar criança</Text>
            </Pressable>

            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.closeBtn,
                { backgroundColor: pressed ? theme.surfaceSubtle : 'transparent' },
              ]}
            >
              <Text style={[styles.closeText, { color: theme.textMuted }]}>Fechar</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    padding: SPACING.md,
  },
  sheet: {
    borderRadius: 16,
    borderWidth: 1,
    padding: SPACING.md,
    maxHeight: '80%',
  },
  title: {
    ...TYPOGRAPHY.sectionTitle,
    marginBottom: SPACING.sm,
  },
  list: {
    maxHeight: 280,
  },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: SPACING.sm,
  },
  rowText: {
    flex: 1,
  },
  name: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  meta: {
    ...TYPOGRAPHY.caption,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: SPACING.sm,
    gap: SPACING.sm,
  },
  addBtn: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: SPACING.md,
    borderRadius: 12,
    borderWidth: 1,
  },
  addText: {
    ...TYPOGRAPHY.bodyMedium,
  },
  closeBtn: {
    minHeight: 48,
    minWidth: 72,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.md,
    borderRadius: 12,
  },
  closeText: {
    ...TYPOGRAPHY.bodyMedium,
  },
});

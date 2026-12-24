import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import React from 'react';
import { Platform, Text, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidTabContainer } from '@/ui/components/AndroidTabContainer';
import { ptBR } from '@/i18n/ptBR';
import { FONT_FAMILY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

const android = Platform.OS === 'android';
const web = Platform.OS === 'web';
const labelStyle = { fontFamily: FONT_FAMILY.medium, fontSize: android ? 14 : 12 };
const androidIconSize = 32;
const androidLabelStyle = {
  ...labelStyle,
  width: '100%',
  textAlign: 'center',
  lineHeight: 20,
  includeFontPadding: false,
  marginBottom: 'auto',
} as const;

export default function TabsLayout() {
  const { theme } = useTheme();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const tabs = (
    <Tabs
      safeAreaInsets={android ? { bottom: 0 } : undefined}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.primary,
        tabBarInactiveTintColor: theme.textMuted,
        tabBarStyle: {
          backgroundColor: theme.surface,
          borderTopColor: theme.border,
          paddingTop: android ? 0 : web ? 6 : 4,
          ...(web && {
            height: 60 + Math.max(insets.bottom, 8),
            paddingBottom: Math.max(insets.bottom, 8),
          }),
          ...(android && {
            elevation: 0,
            height: 64 + Math.ceil(androidLabelStyle.lineHeight * Math.max(1, fontScale)),
          }),
        },
        ...(web && {
          tabBarItemStyle: {
            cursor: 'pointer',
            paddingVertical: 2,
          },
        }),
        ...(android && {
          tabBarLabelPosition: 'below-icon',
          tabBarIconStyle: { width: 36, height: 36, marginTop: 'auto', marginBottom: 4 },
        }),
        tabBarLabelStyle: labelStyle,
        tabBarLabel: android
          ? ({ children, color }) => (
              <Text numberOfLines={1} adjustsFontSizeToFit={fontScale > 1} style={[androidLabelStyle, { color }]}>
                {children}
              </Text>
            )
          : undefined,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: ptBR.tabs.today,
          tabBarAccessibilityLabel: ptBR.tabs.today,
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons name={focused ? 'sunny' : 'sunny-outline'} size={android ? androidIconSize : size} color={typeof color === 'string' ? color : theme.primary} />
          ),
        }}
      />
      <Tabs.Screen
        name="timeline"
        options={{
          title: ptBR.tabs.timeline,
          tabBarAccessibilityLabel: ptBR.tabs.timeline,
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons name={focused ? 'journal' : 'journal-outline'} size={android ? androidIconSize : size} color={typeof color === 'string' ? color : theme.primary} />
          ),
        }}
      />
      <Tabs.Screen
        name="patterns"
        options={{
          title: ptBR.tabs.patterns,
          tabBarAccessibilityLabel: ptBR.tabs.patterns,
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons name={focused ? 'bar-chart' : 'bar-chart-outline'} size={android ? androidIconSize : size} color={typeof color === 'string' ? color : theme.primary} />
          ),
        }}
      />
    </Tabs>
  );

  return android ? <AndroidTabContainer>{tabs}</AndroidTabContainer> : tabs;
}

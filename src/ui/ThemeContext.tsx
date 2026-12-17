import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';
import { useDatabase } from '@/db/DatabaseContext';
import type { ThemeMode } from '@/db/types';
import { getHouseholdSetting, setHouseholdSetting } from '@/features/children/childrenService';
import { DAY_PALETTE, NIGHT_PALETTE, type ThemePalette } from './theme';

interface ThemeContextValue {
  theme: ThemePalette;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const { db, writeQueue, dataVersion, migrationResult } = useDatabase();
  const [themeMode, setThemeModeState] = useState<ThemeMode>('system');

  useEffect(() => {
    if (migrationResult.status !== 'ready') return;
    let active = true;
    getHouseholdSetting(db, 'theme_mode').then((val) => {
      if (!active) return;
      if (val === 'day' || val === 'night' || val === 'system') {
        setThemeModeState(val);
      }
    });
    return () => {
      active = false;
    };
  }, [db, dataVersion, migrationResult.status]);

  const setThemeMode = useCallback(
    async (mode: ThemeMode) => {
      setThemeModeState(mode);
      await setHouseholdSetting(db, writeQueue, 'theme_mode', mode);
    },
    [db, writeQueue],
  );

  const resolvedIsNight =
    themeMode === 'night' || (themeMode === 'system' && systemScheme === 'dark');
  const theme = resolvedIsNight ? NIGHT_PALETTE : DAY_PALETTE;

  return (
    <ThemeContext.Provider value={{ theme, themeMode, setThemeMode }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}

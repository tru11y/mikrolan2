import { swallow } from '@/src/lib/report';
import { createContext, PropsWithChildren, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'mikrolan_theme_mode';

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' }) as string;

export type ThemeColors = {
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  textFaint: string;
  primary: string;
  primaryMuted: string;
  primaryText: string;
  /** @deprecated Use primary with withAlpha instead. Kept for migration. */
  primarySoft: string;
  /** Alias for primaryMuted — used where a secondary accent was needed. */
  secondary: string;
  gold: string;
  goldText: string;
  danger: string;
  success: string;
  warning: string;
  mono: string;
  onStrong: string;
};

export const darkColors: ThemeColors = {
  bg: '#0B1B2B',
  surface: '#12293B',
  surfaceAlt: '#1A3348',
  border: '#2A4056',
  text: '#F5F7FA',
  textMuted: '#9DB2C4',
  textFaint: '#5B7488',
  primary: '#0E7C86',
  primaryMuted: '#17B5A4',
  primaryText: '#FFFFFF',
  primarySoft: '#17B5A4',
  secondary: '#17B5A4',
  gold: '#F2A900',
  goldText: '#0B1B2B',
  danger: '#E5484D',
  success: '#30A46C',
  warning: '#F5A623',
  mono,
  onStrong: '#FFFFFF',
};

export const lightColors: ThemeColors = {
  bg: '#FAFAFA',
  surface: '#FFFFFF',
  surfaceAlt: '#F2F2F5',
  border: '#E0E0E6',
  text: '#111118',
  textMuted: '#6B6B80',
  textFaint: '#9999AA',
  primary: '#0E7C86',
  primaryMuted: '#0A5A61',
  primaryText: '#FFFFFF',
  primarySoft: '#0A5A61',
  secondary: '#0A5A61',
  gold: '#F2A900',
  goldText: '#FFFFFF',
  danger: '#CD2B31',
  success: '#18794E',
  warning: '#D48D00',
  mono,
  onStrong: '#FFFFFF',
};

type ThemeContextValue = {
  mode: ThemeMode;
  colors: ThemeColors;
  setMode: (mode: ThemeMode) => void;
  toggle: () => void;
};

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'dark',
  colors: darkColors,
  setMode: () => {},
  toggle: () => {},
});

export function ThemeProvider({ children }: PropsWithChildren) {
  const [mode, setModeState] = useState<ThemeMode>('dark');

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY).then((v: string | null) => {
      if (v === 'light' || v === 'dark') setModeState(v);
    }).catch(swallow('theme.read'));
  }, []);

  const setMode = useCallback((m: ThemeMode) => {
    setModeState(m);
    AsyncStorage.setItem(STORAGE_KEY, m).catch(swallow('theme.persist'));
  }, []);

  const toggle = useCallback(() => {
    setMode(mode === 'dark' ? 'light' : 'dark');
  }, [mode, setMode]);

  const colors = mode === 'dark' ? darkColors : lightColors;

  const value = useMemo(
    () => ({ mode, colors, setMode, toggle }),
    [mode, colors, setMode, toggle],
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeColors {
  return useContext(ThemeContext).colors;
}

export function useThemeMode() {
  const ctx = useContext(ThemeContext);
  return { mode: ctx.mode, setMode: ctx.setMode, toggle: ctx.toggle };
}

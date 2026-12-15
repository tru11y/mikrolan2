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

// Direction « Signal » (refonte V2). Sombre : primaire clair + texte sombre posé dessus,
// comme les thèmes sombres Material 3 — un bleu assez foncé pour porter du blanc
// serait illisible en texte de lien sur le fond. Contrastes vérifiés ≥ 4,5:1.
export const darkColors: ThemeColors = {
  bg: '#0A0E14',
  surface: '#111821',
  surfaceAlt: '#18212D',
  border: '#223041',
  text: '#E8EEF5',
  textMuted: '#93A3B8',
  textFaint: '#5E6B7C',
  primary: '#6F95FF',
  primaryMuted: '#5A86FF',
  primaryText: '#0A0E14',
  primarySoft: '#5A86FF',
  secondary: '#5A86FF',
  gold: '#E8A317',
  goldText: '#0A0E14',
  danger: '#FF6B6B',
  success: '#3FD68F',
  warning: '#F2B33D',
  mono,
  onStrong: '#FFFFFF',
};

export const lightColors: ThemeColors = {
  bg: '#F4F6F9',
  surface: '#FFFFFF',
  surfaceAlt: '#E9EEF5',
  border: '#D5DDE7',
  text: '#0E1621',
  textMuted: '#556274',
  textFaint: '#8C97A6',
  primary: '#2F5FE0',
  primaryMuted: '#2550C4',
  primaryText: '#FFFFFF',
  primarySoft: '#2550C4',
  secondary: '#2550C4',
  gold: '#946100',
  goldText: '#FFFFFF',
  danger: '#C4302B',
  success: '#0E7A4A',
  warning: '#8A5A00',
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

export type AppLanguage = 'fr' | 'en';

export const LANGUAGE_STORAGE_KEY = 'mikrolan_language';
export const DEFAULT_LANGUAGE: AppLanguage = 'fr';

export function isAppLanguage(value: unknown): value is AppLanguage {
  return value === 'fr' || value === 'en';
}

// The phone's own language is deliberately ignored: many phones in our markets
// are set to English while their owners work in French.
export function resolveStoredLanguage(stored: string | null | undefined): AppLanguage {
  return isAppLanguage(stored) ? stored : DEFAULT_LANGUAGE;
}

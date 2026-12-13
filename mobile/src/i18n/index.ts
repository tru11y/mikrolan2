import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import AsyncStorage from '@react-native-async-storage/async-storage';
import fr from './locales/fr.json';
import en from './locales/en.json';
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  resolveStoredLanguage,
  type AppLanguage,
} from '@/src/lib/appLanguage';

i18n.use(initReactI18next).init({
  resources: { fr: { translation: fr }, en: { translation: en } },
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  interpolation: { escapeValue: false },
});

// The choice used to be written but never read back, so every restart reset it to French.
AsyncStorage.getItem(LANGUAGE_STORAGE_KEY)
  .then((stored) => {
    const language = resolveStoredLanguage(stored);
    if (language !== i18n.language) return i18n.changeLanguage(language);
  })
  .catch(() => undefined);

export async function setAppLanguage(language: AppLanguage): Promise<void> {
  await i18n.changeLanguage(language);
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, language);
}

export default i18n;

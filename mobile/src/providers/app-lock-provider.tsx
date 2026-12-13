import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import {
  AppState,
  type AppStateStatus,
  BackHandler,
  Modal,
  Text,
  View,
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Button } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { useAuth } from '@/src/providers/auth-provider';
import { getStoredValue, setStoredValue } from '@/src/lib/storage';

const INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
const PREF_KEY = (userId: string) => `mikrolan_applock_enabled_${userId}`;

type AppLockContextValue = {
  /** L'appareil a une biométrie/un code enrollé — sinon le toggle n'a pas de sens. */
  supported: boolean;
  /** Préférence de CET utilisateur sur CET appareil (stockée localement). */
  enabled: boolean;
  setEnabled: (value: boolean) => Promise<void>;
};

const AppLockContext = createContext<AppLockContextValue | null>(null);

export function useAppLock(): AppLockContextValue {
  const value = useContext(AppLockContext);
  if (!value) throw new Error('useAppLock must be used inside AppLockProvider');
  return value;
}

export function AppLockProvider({ children }: PropsWithChildren) {
  const theme = useTheme();
  const { t } = useTranslation();
  const { isAuthenticated, me } = useAuth();
  const userId = me?.user.id ?? null;

  const [locked, setLocked] = useState(false);
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabledState] = useState(true);
  const backgroundedAt = useRef<number | null>(null);
  const appState = useRef<AppStateStatus>(AppState.currentState);
  // Vrai tant que le verrou n'a pas été armé une fois dans ce process.
  const coldStart = useRef(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();
      if (mounted) setSupported(hasHardware && isEnrolled);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Préférence par compte : chaque utilisateur qui se connecte sur cet
  // appareil garde son propre choix (par défaut activé si dispo).
  useEffect(() => {
    if (!userId) return;
    let mounted = true;
    (async () => {
      const stored = await getStoredValue(PREF_KEY(userId));
      if (mounted) setEnabledState(stored !== 'false');
    })();
    return () => {
      mounted = false;
    };
  }, [userId]);

  const setEnabled = useCallback(
    async (value: boolean): Promise<void> => {
      setEnabledState(value);
      if (userId) await setStoredValue(PREF_KEY(userId), value ? 'true' : 'false');
    },
    [userId],
  );

  const active = isAuthenticated && supported && enabled;

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const prev = appState.current;
      appState.current = next;

      if (prev === 'active' && next !== 'active') {
        backgroundedAt.current = Date.now();
        return;
      }

      if (next === 'active' && prev !== 'active') {
        const since = backgroundedAt.current;
        backgroundedAt.current = null;
        if (active && since !== null && Date.now() - since > INACTIVITY_TIMEOUT_MS) {
          setLocked(true);
        }
      }
    });
    return () => sub.remove();
  }, [active]);

  useEffect(() => {
    if (!active) {
      setLocked(false);
      return;
    }
    // Démarrage à froid (kill + relance) : si le verrou est actif, exiger la
    // biométrie d'emblée au lieu de démarrer déverrouillé (contournement).
    if (coldStart.current) {
      coldStart.current = false;
      setLocked(true);
    }
  }, [active]);

  async function unlock(): Promise<void> {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Déverrouiller MikroLan',
      cancelLabel: 'Annuler',
      disableDeviceFallback: false,
    });
    if (result.success) setLocked(false);
  }

  useEffect(() => {
    if (locked) void unlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked]);

  // Back Android pendant le lock : relancer l'auth plutôt que quitter l'app.
  useEffect(() => {
    if (!locked) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      void unlock();
      return true;
    });
    return () => sub.remove();
  }, [locked]);

  const value = useMemo(
    () => ({ supported, enabled, setEnabled }),
    [supported, enabled, setEnabled],
  );

  return (
    <AppLockContext.Provider value={value}>
      {children}
      <Modal visible={locked} animationType="fade" statusBarTranslucent>
        <View style={{ flex: 1, backgroundColor: theme.bg, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 }}>
          <Ionicons name="lock-closed" size={40} color={theme.primary} />
          <Text style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>{t('appLock.locked')}</Text>
          <Text style={{ color: theme.textMuted, fontSize: 14, textAlign: 'center' }}>
            {t('appLock.authenticate')}
          </Text>
          <Button title={t('appLock.unlock')} onPress={() => void unlock()} />
        </View>
      </Modal>
    </AppLockContext.Provider>
  );
}


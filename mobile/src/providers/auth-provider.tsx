import { reportSilent, swallow } from '@/src/lib/report';
import { useRouter } from 'expo-router';
import {
  createContext,
  PropsWithChildren,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Constants from 'expo-constants';
import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import {
  api,
  bootstrapApiState,
  clearAuthTokens,
  extractErrorMessage,
  getApiBaseUrl,
  getAuthTokens,
  setApiBaseUrl,
  setApiEventHandlers,
  setAuthTokens,
  type Entitlement,
  type Me,
} from '@/src/lib/api';
import { deleteLocalCredentials } from '@/src/lib/router-credentials';
import { clearSeenNotifications } from '@/src/providers/push-notifications-provider';
import { fetchProfileWithRetry, bootstrapRestoreAction, shouldPurgeOnReconnect } from '@/src/lib/authRestore';
import { callWithDeadline } from '@/src/lib/hardTimeout';
import NetInfo from '@react-native-community/netinfo';
import { Platform } from 'react-native';
import { googleSignInAvailable } from '@/src/lib/platformPolicy';

WebBrowser.maybeCompleteAuthSession();

// Échéance dure du chargement du profil au démarrage : au-delà, la promesse est
// rejetée (abort natif) pour que la séquence de bootstrap se termine toujours et
// ne laisse jamais un spinner plein écran infini si le serveur ne répond pas.
const BOOTSTRAP_TIMEOUT_MS = 15000;

const GOOGLE_WEB_CLIENT_ID = Constants.expoConfig?.extra?.googleWebClientId as string | undefined;
const GOOGLE_ANDROID_CLIENT_ID = Constants.expoConfig?.extra?.googleAndroidClientId as string | undefined;
const GOOGLE_IOS_CLIENT_ID = Constants.expoConfig?.extra?.googleIosClientId as string | undefined;

async function clearAllLocalRouterCredentials(): Promise<void> {
  try {
    const routers = await api.routers.list();
    await Promise.all(
      routers.map((router) => deleteLocalCredentials(router.id)),
    );
  } catch (e) {
    // Logout must not be blocked by this cleanup, but keep the trace.
    reportSilent('logout.clear-local-creds', e);
  }
}

type AuthContextValue = {
  isReady: boolean;
  isAuthenticated: boolean;
  /**
   * Session valide (jetons présents) dont le profil n'a pas encore pu être
   * rechargé faute de réseau : on retente au retour de la connexion. Les
   * gardes de navigation affichent un écran de chargement au lieu de renvoyer
   * au login, pour ne pas simuler une déconnexion sur une coupure passagère.
   */
  isRestoring: boolean;
  /** Le bootstrap a échoué/expiré : afficher un état d'erreur + Réessayer. */
  bootFailed: boolean;
  /** Relance la séquence de bootstrap (chargement du profil). */
  retryBootstrap: () => void;
  isBusy: boolean;
  me: Me | null;
  isPro: boolean;
  /** Gestion à distance autorisée (forfait actif ou essai en cours). */
  hasRemote: boolean;
  /** Décidé par le serveur ; l'app ne fait que le refléter. */
  entitlement: Entitlement;
  /** L'essai est terminé et aucun forfait n'est actif. */
  isLocked: boolean;
  /** Les CGU / la politique publiées ne sont pas celles que l'utilisateur a acceptées. */
  needsLegalConsent: boolean;
  acceptLegal: (regulatoryAttestation: boolean) => Promise<void>;
  apiBaseUrl: string;
  error: string | null;
  clearError: () => void;
  signup: (
    tenantName: string,
    email: string,
    password: string,
    regulatoryAttestation: boolean,
    country?: string,
  ) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  googleLogin: (idToken: string, nonce?: string) => Promise<void>;
  googleAuthAvailable: boolean;
  promptGoogleLogin: () => void;
  /**
   * Ré-authentification Google SANS connexion : renvoie le jeton d'identité
   * (ex. pour confirmer la suppression du compte), ou null si annulé/échoué.
   */
  reauthenticateWithGoogle: () => Promise<string | null>;
  appleLogin: (
    identityToken: string,
    nonce?: string,
    fullName?: string,
  ) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  updateApiBaseUrl: (value: string) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [isReady, setIsReady] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [restorePending, setRestorePending] = useState(false);
  const [bootFailed, setBootFailed] = useState(false);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [apiBaseUrl, setApiBaseUrlState] = useState(getApiBaseUrl());

  const nonceRef = useRef(Crypto.randomUUID());
  const [nonceHash, setNonceHash] = useState<string | null>(null);

  useEffect(() => {
    Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nonceRef.current).then(
      setNonceHash,
    ).catch(swallow('auth.nonce-hash'));
  }, []);

  const [, googleResponse, promptGoogle] = Google.useIdTokenAuthRequest({
    clientId: GOOGLE_WEB_CLIENT_ID,
    androidClientId: GOOGLE_ANDROID_CLIENT_ID,
    // Le hook exige un iosClientId sur iOS (sinon il lève au montage). Sans client iOS configuré,
    // le repli évite le crash et `googleAuthAvailable` masque le bouton.
    iosClientId: GOOGLE_IOS_CLIENT_ID ?? GOOGLE_WEB_CLIENT_ID,
    extraParams: nonceHash ? { nonce: nonceHash } : undefined,
  });

  // Présent pendant une ré-authentification : la réponse Google lui revient au
  // lieu d'ouvrir une session.
  const googleReauthRef = useRef<((idToken: string | null) => void) | null>(null);

  useEffect(() => {
    if (!googleResponse) return;
    const resolveReauth = googleReauthRef.current;
    if (resolveReauth) {
      googleReauthRef.current = null;
      resolveReauth(googleResponse.type === 'success' ? googleResponse.params.id_token || null : null);
      return;
    }
    if (googleResponse.type === 'success') {
      const idToken = googleResponse.params.id_token;
      if (idToken) {
        googleLogin(idToken, nonceRef.current).catch((e) => setError(extractErrorMessage(e)));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [googleResponse]);

  useEffect(() => {
    let mounted = true;
    async function boot() {
      try {
        await bootstrapApiState();
        if (!mounted) return;
        setApiBaseUrlState(getApiBaseUrl());
        setApiEventHandlers({
          onUnauthorized: () => {
            queryClient.clear();
            setMe(null);
            router.replace('/login');
          },
          onTokensChanged: () => setApiBaseUrlState(getApiBaseUrl()),
        });

        if (!getAuthTokens()) {
          setMe(null);
          return;
        }
        // Échéance dure : si /auth/me ne répond jamais (serveur injoignable,
        // connexion suspendue après coupure), on rejette au lieu de rester bloqué.
        setMe(
          await fetchProfileWithRetry(() =>
            callWithDeadline((signal) => api.auth.meWithSignal(signal), BOOTSTRAP_TIMEOUT_MS),
          ),
        );
      } catch (e) {
        reportSilent('auth.restore-session', e);
        if (bootstrapRestoreAction(e) === 'retry-pending') {
          // Réseau coupé ou serveur indisponible : on garde les jetons et on retentera au retour du réseau.
          // On expose aussi un échec explicite pour offrir un bouton Réessayer
          // plutôt qu'un spinner infini quand le réseau du téléphone fonctionne.
          if (mounted) {
            setRestorePending(true);
            setBootFailed(true);
          }
        } else {
          await clearAuthTokens();
        }
        if (mounted) setMe(null);
      } finally {
        if (mounted) setIsReady(true);
      }
    }
    void boot();
    return () => {
      mounted = false;
    };
  }, [router, queryClient, bootAttempt]);

  const retryBootstrap = (): void => {
    setBootFailed(false);
    setRestorePending(false);
    setIsReady(false);
    setBootAttempt((n) => n + 1);
  };

  useEffect(() => {
    if (!restorePending || me) return;
    let active = true;
    const unsubscribe = NetInfo.addEventListener((state) => {
      if (!state.isConnected || !active) return;
      fetchProfileWithRetry(() => api.auth.me(), { delaysMs: [] })
        .then((profile) => {
          if (!active) return;
          setMe(profile);
          setRestorePending(false);
          setBootFailed(false);
        })
        .catch(async (e) => {
          if (!shouldPurgeOnReconnect(e, active)) return;
          await clearAuthTokens();
          if (active) setRestorePending(false);
        });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [restorePending, me]);

  async function afterAuth(): Promise<void> {
    const fresh = await api.auth.me();
    setMe(fresh);
    // Routing par rôle serveur. TICKET_VERIFIER va directement sur le shell
    // vendeur ; aucun autre rôle ne doit l'atteindre et vice versa.
    if (fresh?.user?.role === 'TICKET_VERIFIER') {
      router.replace('/(verifier)/verify');
    } else {
      router.replace('/(tabs)');
    }
  }

  async function signup(
    tenantName: string,
    email: string,
    password: string,
    regulatoryAttestation: boolean,
    country?: string,
  ): Promise<void> {
    setIsBusy(true);
    setError(null);
    try {
      // L'écran d'inscription n'envoie le formulaire qu'une fois la case cochée ;
      // on enregistre la version publiée au moment de l'envoi.
      const legal = await api.legal.versions();
      await setAuthTokens(
        await api.auth.signup(
          tenantName,
          email,
          password,
          { termsVersion: legal.terms, privacyVersion: legal.privacy, regulatoryAttestation },
          country,
        ),
      );
      await afterAuth();
    } catch (e) {
      setError(extractErrorMessage(e));
      throw e;
    } finally {
      setIsBusy(false);
    }
  }

  async function login(email: string, password: string): Promise<void> {
    setIsBusy(true);
    setError(null);
    try {
      await setAuthTokens(await api.auth.login(email, password));
      await afterAuth();
    } catch (e) {
      setError(extractErrorMessage(e));
      throw e;
    } finally {
      setIsBusy(false);
    }
  }

  async function googleLogin(idToken: string, nonce?: string): Promise<void> {
    setIsBusy(true);
    setError(null);
    try {
      await setAuthTokens(await api.auth.googleLogin(idToken, nonce));
      await afterAuth();
    } catch (e) {
      setError(extractErrorMessage(e));
      throw e;
    } finally {
      setIsBusy(false);
    }
  }

  async function appleLogin(
    identityToken: string,
    nonce?: string,
    fullName?: string,
  ): Promise<void> {
    setIsBusy(true);
    setError(null);
    try {
      await setAuthTokens(await api.auth.appleLogin(identityToken, nonce, fullName));
      await afterAuth();
    } catch (e) {
      setError(extractErrorMessage(e));
      throw e;
    } finally {
      setIsBusy(false);
    }
  }

  async function logout(): Promise<void> {
    setIsBusy(true);
    try {
      // Le vendeur de vérification n'a aucun routeur ni identifiant local (et le serveur lui refuse la liste).
      if (me?.user.role !== 'TICKET_VERIFIER') await clearAllLocalRouterCredentials();
      await api.auth.logout();
    } catch (e) {
      reportSilent('auth.logout', e);
    } finally {
      clearSeenNotifications();
      await clearAuthTokens();
      // Les clés de requête ne portent pas l'identité du compte : sans purge, un
      // autre compte connecté ensuite verrait les données de celui-ci.
      queryClient.clear();
      setMe(null);
      setIsBusy(false);
      router.replace('/login');
    }
  }

  function reauthenticateWithGoogle(): Promise<string | null> {
    // Une demande précédente restée sans réponse est abandonnée.
    googleReauthRef.current?.(null);
    return new Promise((resolve) => {
      googleReauthRef.current = resolve;
      promptGoogle().catch((e) => {
        reportSilent('auth.google-reauth-prompt', e);
        if (googleReauthRef.current === resolve) googleReauthRef.current = null;
        resolve(null);
      });
    });
  }

  async function refreshProfile(): Promise<void> {
    setMe(await api.auth.me());
  }

  async function acceptLegal(regulatoryAttestation: boolean): Promise<void> {
    const legal = me?.legal;
    if (!legal) return;
    await api.auth.acceptLegal({
      termsVersion: legal.terms,
      privacyVersion: legal.privacy,
      regulatoryAttestation,
    });
    setMe(await api.auth.me());
  }

  async function updateApiBaseUrl(value: string): Promise<void> {
    setApiBaseUrlState(await setApiBaseUrl(value));
  }

  // Tant que /auth/me n'a pas répondu on ne verrouille rien : un faux cadenas
  // au démarrage serait pire qu'un écran vide.
  const entitlement: Entitlement = me?.entitlement ?? {
    tier: 'FREE',
    localAllowed: true,
    remoteAllowed: false,
    endsAt: null,
    daysLeft: 0,
    tierKey: null,
    routerLimit: null,
    userLimit: null,
    cloudBackup: false,
    a4Printing: false,
    prioritySupport: false,
    routerLinking: false,
    onlineTicketSales: false,
  };

  const needsLegalConsent = Boolean(
    me?.legal &&
      (me.user.termsVersion !== me.legal.terms ||
        me.user.privacyVersion !== me.legal.privacy ||
        // L'attestation de régularité est versionnée sur les CGU : son absence vaut consentement manquant.
        me.user.regulatoryAttestationVersion !== me.legal.terms),
  );

  const contextValue = useMemo<AuthContextValue>(
    () => ({
      isReady,
      isAuthenticated: Boolean(me),
      isRestoring: restorePending && !me,
      bootFailed: bootFailed && !me,
      retryBootstrap,
      isBusy,
      me,
      isPro: entitlement.tier === 'PRO',
      hasRemote: entitlement.remoteAllowed,
      entitlement,
      isLocked: entitlement.tier === 'LOCKED',
      needsLegalConsent,
      acceptLegal,
      apiBaseUrl,
      error,
      clearError: () => setError(null),
      signup,
      login,
      googleLogin,
      googleAuthAvailable: googleSignInAvailable(Platform.OS, { web: GOOGLE_WEB_CLIENT_ID, ios: GOOGLE_IOS_CLIENT_ID }),
      promptGoogleLogin: () => {
        promptGoogle().catch(swallow('auth.google-prompt'));
      },
      reauthenticateWithGoogle,
      appleLogin,
      logout,
      refreshProfile,
      updateApiBaseUrl,
    }),
    [apiBaseUrl, bootFailed, entitlement, error, isBusy, isReady, me, needsLegalConsent, promptGoogle, restorePending],
  );

  return (
    <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}

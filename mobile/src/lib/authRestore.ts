/**
 * Restauration de session : une erreur réseau, un délai dépassé ou une panne serveur ne doivent JAMAIS
 * effacer les jetons de connexion ; seul un rejet explicite du serveur (401/403, autre 4xx) le fait.
 * Fonctions pures, sans dépendance.
 */
type HttpLikeError = { response?: { status?: number } } | null | undefined;

export function httpStatus(err: unknown): number | undefined {
  return (err as HttpLikeError)?.response?.status;
}

/** Transitoire = pas de réponse du serveur (réseau, délai) ou réponse 408/429/5xx : on garde la session. */
export function isTransientError(err: unknown): boolean {
  // Marqueur explicite : un 401 dont le refresh a échoué TRANSITOIREMENT (serveur
  // injoignable) est reclassé transitoire par l'interceptor pour éviter un faux
  // logout au bootstrap.
  if ((err as { isTransient?: boolean } | null)?.isTransient === true) return true;
  const status = httpStatus(err);
  if (status === undefined) return true;
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Décision pure sur l'échec d'un refresh de jeton (#175/#176) :
 * - transitoire (réseau/délai/5xx) → on NE touche PAS à la session ;
 * - rejet explicite 401/403 → purge des jetons ;
 * - autre → aucune action (laisse remonter l'échec sans déconnecter).
 */
export type RefreshErrorAction = 'transient' | 'purge' | 'noop';
export function classifyRefreshError(err: unknown): RefreshErrorAction {
  if (isTransientError(err)) return 'transient';
  const status = httpStatus(err);
  return status === 401 || status === 403 ? 'purge' : 'noop';
}

/**
 * Décision pure côté intercepteur une fois le refresh résolu :
 * - 'transient' → rejeter la requête sans purge (session conservée) ;
 * - échec (null) → purge seulement si on est l'initiateur, puis rejet ;
 * - succès → rejouer la requête.
 */
export type RefreshRetryOutcome = 'retry' | 'reject' | 'purge-and-reject';
export function interceptorRefreshOutcome(
  refreshed: unknown,
  isInitiator: boolean,
): RefreshRetryOutcome {
  if (refreshed === 'transient') return 'reject';
  if (!refreshed) return isInitiator ? 'purge-and-reject' : 'reject';
  return 'retry';
}

/**
 * 401 « métier » d'une action sensible (ré-authentification refusée : mauvais mot
 * de passe, code 2FA requis ou invalide, mauvais compte Google/Apple). La session
 * est toujours valide : ne ni rafraîchir ni purger, sinon l'utilisateur est
 * déconnecté au lieu de voir l'erreur et de pouvoir corriger sa saisie.
 */
const REAUTH_CHALLENGE_CODES = new Set([
  'AUTH_WRONG_PASSWORD',
  'AUTH_PASSWORD_REQUIRED',
  'AUTH_MFA_REQUIRED',
  'AUTH_MFA_INVALID',
  'AUTH_GOOGLE_WRONG_ACCOUNT',
  'AUTH_GOOGLE_INVALID',
  'AUTH_APPLE_INVALID',
]);
export function isReauthChallenge(status: number | undefined, errorCode: unknown): boolean {
  return status === 401 && typeof errorCode === 'string' && REAUTH_CHALLENGE_CODES.has(errorCode);
}

/**
 * Décision pure au bootstrap : une erreur transitoire garde la session (réessai
 * en attente), seul un rejet non transitoire purge.
 */
export type RestoreErrorAction = 'retry-pending' | 'purge';
export function bootstrapRestoreAction(err: unknown): RestoreErrorAction {
  return isTransientError(err) ? 'retry-pending' : 'purge';
}

/** Au retour réseau : on ne purge que si l'écran est actif ET l'erreur non transitoire. */
export function shouldPurgeOnReconnect(err: unknown, active: boolean): boolean {
  return active && !isTransientError(err);
}

const DEFAULT_DELAYS_MS = [1000, 2500];

/** Relit le profil ; réessaie les erreurs transitoires avec une courte attente, jamais les rejets. */
export async function fetchProfileWithRetry<T>(
  fetchMe: () => Promise<T>,
  opts: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const delays = opts.delaysMs ?? DEFAULT_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchMe();
    } catch (err) {
      const wait = delays[attempt];
      if (!isTransientError(err) || wait === undefined) throw err;
      await sleep(wait);
    }
  }
}

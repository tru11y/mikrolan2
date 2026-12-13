import type { RouterItem } from './api.ts';

type RouterState = Pick<RouterItem, 'mode' | 'health'>;

/** Le compte en direct n'a de sens que pour un routeur distant joignable. */
export function liveCountUsable(r: RouterState): boolean {
  return r.mode === 'REMOTE' && r.health === 'ONLINE';
}

/**
 * Clients connectés d'un routeur, ou `null` si personne ne peut le dire :
 * - hors ligne → 0 (un cache direct ou un compteur d'avant la coupure ne compte plus) ;
 * - distant en ligne → direct, sinon compteur serveur ;
 * - local → inconnu ici (seul l'écran Routeur, sur le Wi-Fi du routeur, le lit).
 */
export function connectedCount(r: RouterState, live: number | null, counter: number | null): number | null {
  if (r.health === 'OFFLINE') return 0;
  if (r.mode !== 'REMOTE') return null;
  if (liveCountUsable(r) && live != null) return live;
  return counter;
}

/** Total exact seulement si chaque routeur est connu ; sinon `null` (l'appelant se rabat ailleurs). */
export function connectedTotal(values: readonly (number | null)[]): number | null {
  if (values.some((v) => v == null)) return null;
  return (values as number[]).reduce((a, b) => a + b, 0);
}

/**
 * Garde-fou « flip heartbeat » (cause de déconnexion/rafraîchissement intempestif).
 *
 * Le flux SSE routeur comme le flux d'évènements d'exploitation émettent un
 * keepalive HEARTBEAT (~toutes les 5 min) qui ne porte AUCUN état : il ne doit
 * jamais muter le cache ni déclencher le moindre traitement d'évènement.
 *
 * Fonction pure, sans aucune dépendance React Native / Expo : chargeable et
 * testable hors runtime. Les deux canaux appellent ce prédicat au tout début de
 * leur handler et renvoient immédiatement (`return`) s'il est vrai.
 */
export const HEARTBEAT = 'HEARTBEAT';

export function isHeartbeat(type: string | undefined | null): boolean {
  return type === HEARTBEAT;
}

import { RouterLinkAuthMode } from '@prisma/client';

/**
 * État d'onboarding RADIUS d'un routeur (membre) au sein d'un lien.
 *
 * Aujourd'hui cet état n'est pas stocké en clair : il se dérive du couple
 * (link.authMode, member.radiusReadyAt). On le rend explicite ici pour garder
 * les transitions d'activation/désactivation centralisées et gardées, sans
 * toucher au schéma Prisma.
 *
 * - DIRECT  : le lien est en mode DIRECT → le membre n'est pas géré par RADIUS.
 * - PENDING : le lien est en mode RADIUS, mais le NAS n'est pas (encore)
 *             provisionné côté routeur (radiusReadyAt null).
 * - READY   : le lien est en mode RADIUS et le NAS est provisionné
 *             (use-radius confirmé, radiusReadyAt daté).
 */
export enum RouterLinkMemberState {
  DIRECT = 'DIRECT',
  PENDING = 'PENDING',
  READY = 'READY',
}

/**
 * Table des transitions autorisées : état courant → états cibles permis.
 * Les auto-transitions (idempotence : ré-activer un membre déjà READY, ou
 * désactiver un membre déjà PENDING) sont explicitement permises car les flux
 * d'activation/désactivation doivent rester rejouables sans erreur.
 *
 * Transitions interdites (exemples) : DIRECT → READY (on ne peut pas provisionner
 * un NAS sans passer le lien en RADIUS d'abord → PENDING).
 */
const ALLOWED_TRANSITIONS: Readonly<Record<RouterLinkMemberState, readonly RouterLinkMemberState[]>> = {
  [RouterLinkMemberState.DIRECT]: [RouterLinkMemberState.DIRECT, RouterLinkMemberState.PENDING],
  [RouterLinkMemberState.PENDING]: [
    RouterLinkMemberState.PENDING,
    RouterLinkMemberState.READY,
    RouterLinkMemberState.DIRECT,
  ],
  [RouterLinkMemberState.READY]: [
    RouterLinkMemberState.READY,
    RouterLinkMemberState.PENDING,
    RouterLinkMemberState.DIRECT,
  ],
};

/** Erreur levée quand une transition d'état de membre est illégale (invariant interne violé). */
export class IllegalRouterLinkTransitionError extends Error {
  constructor(
    readonly from: RouterLinkMemberState,
    readonly to: RouterLinkMemberState,
  ) {
    super(`Transition d'onboarding routeur illégale : ${from} → ${to}`);
    this.name = 'IllegalRouterLinkTransitionError';
  }
}

/** Dérive l'état d'onboarding d'un membre depuis (authMode du lien, radiusReadyAt du membre). */
export function routerLinkMemberState(
  authMode: RouterLinkAuthMode,
  radiusReadyAt: Date | null | undefined,
): RouterLinkMemberState {
  if (authMode !== RouterLinkAuthMode.RADIUS) return RouterLinkMemberState.DIRECT;
  return radiusReadyAt ? RouterLinkMemberState.READY : RouterLinkMemberState.PENDING;
}

/** Vrai si la transition `from → to` est autorisée par la table. */
export function canTransition(from: RouterLinkMemberState, to: RouterLinkMemberState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Garde : lève `IllegalRouterLinkTransitionError` si la transition est interdite. */
export function assertTransition(from: RouterLinkMemberState, to: RouterLinkMemberState): void {
  if (!canTransition(from, to)) {
    throw new IllegalRouterLinkTransitionError(from, to);
  }
}

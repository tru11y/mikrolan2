/**
 * Présentation commune aux deux écrans de ticket (« Vérifier un ticket », « Lot de tickets »),
 * isolée SANS import runtime (react-native, axios…) pour être couverte par `node --test`.
 */

import type { VoucherStatus } from './api.ts';
import { fmtPlanDuration, type TicketState } from './ticketVerification.ts';
import { formatNumber } from './format.ts';

/** Ce qu'un vendeur annonce au client sous le code : `Journée · 1 j · 500 FCFA`. */
export function ticketMetaLine(
  plan: { name: string; durationMinutes: number; priceXof: number },
  language: string | undefined,
): string {
  return [plan.name, fmtPlanDuration(plan.durationMinutes), `${formatNumber(plan.priceXof, language)} FCFA`]
    .filter(Boolean)
    .join(' · ');
}

/** Un ticket annulé ne peut plus être repartagé, réimprimé ni téléchargé (le serveur répond 409). */
export function isTicketActionable(status: VoucherStatus): boolean {
  return status !== 'REVOKED';
}

/**
 * Révoqué ou absent du routeur : parler d'expiration ou de temps restant n'aurait aucun sens,
 * le ticket ne peut plus ouvrir de session quelle que soit la date.
 */
export function hasValidityWindow(state: TicketState): boolean {
  return state !== 'REVOKED' && state !== 'UNAVAILABLE';
}

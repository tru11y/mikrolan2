import { VoucherStatus } from '@prisma/client';
import { valueVoucherLine } from '../revenue/revenue.service';

/**
 * Cœur de calcul du rapprochement de caisse — fonctions PURES, sans Prisma ni
 * contexte, pour que la règle métier soit testable seule.
 * Conception : docs/CAISSE_RAPPROCHEMENT.md §3.
 *
 * Ce que ce calcul PEUT dire : sur la durée, combien d'argent manque au regard
 * des tickets confiés à une personne et réellement consommés.
 * Ce qu'il NE PEUT PAS dire : pourquoi il manque (ticket offert, impayé,
 * erreur de comptage, liasse coupée dans l'autre sens…), ni qui a pris
 * l'argent. L'interface affiche un écart, elle n'accuse personne.
 */

/** Statuts qui prouvent qu'un ticket est sorti de la liasse (§3.2). */
const SOLD_STATUSES: ReadonlySet<VoucherStatus> = new Set<VoucherStatus>([
  // Première connexion faite : le client l'a eu en main, en cours ou terminé.
  VoucherStatus.ACTIVE,
  VoucherStatus.USED,
  // Activé puis périmé : il a servi. Volontairement plus large que
  // RevenueService (qui ne retient que ACTIVE/USED) — l'écran le dit à
  // l'utilisateur via `cash.widerThanSalesNotice`.
  VoucherStatus.EXPIRED,
]);

/** Un ticket tel que lu en base pour la valorisation. */
export interface CountableTicket {
  status: VoucherStatus;
  usedAt: Date | null;
  priceXofAtActivation: number | null;
  priceSnapshotSource: string | null;
  /** Prix courant du forfait, pour reconstruire un montant sans snapshot. */
  currentPlanPriceXof: number | undefined;
}

/** Période de rapprochement, bornes `]start, end]` (clôture séquentielle). */
export interface Period {
  start: Date;
  end: Date;
}

export interface ExpectedValue {
  expectedXof: number;
  /** Tickets consommés comptés dans `expectedXof`. */
  ticketCount: number;
  /** Part valorisée à un prix approché (forfait modifié depuis l'activation). */
  estimatedCount: number;
  /** Tickets consommés dont la valeur est inconnue : hors de `expectedXof`. */
  unknownCount: number;
}

export const EMPTY_EXPECTED: Readonly<ExpectedValue> = Object.freeze({
  expectedXof: 0,
  ticketCount: 0,
  estimatedCount: 0,
  unknownCount: 0,
});

/**
 * Un ticket compte-t-il comme vendu sur cette période ?
 *
 * - `usedAt` nul → jamais activé : encore en liasse, ou vendu mais pas gratté.
 *   Aucune preuve de vente, donc non compté (c'est la source de la marge
 *   d'erreur assumée : un écart négatif est normal).
 * - `REVOKED` → annulé par l'exploitant, retiré quelle que soit l'histoire.
 * - `GENERATED` avec un `usedAt` → incohérence de données, jamais comptée
 *   plutôt que valorisée à tort.
 * - Bornes `]start, end]` : la remise N clôt la période ouverte par la
 *   remise N-1, sans trou ni double comptage.
 */
export function isCountableSale(ticket: CountableTicket, period: Period): boolean {
  if (ticket.usedAt === null) return false;
  if (!SOLD_STATUSES.has(ticket.status)) return false;
  const used = ticket.usedAt.getTime();
  return used > period.start.getTime() && used <= period.end.getTime();
}

/**
 * Valeur attendue d'un ensemble de tickets sur une période.
 * La valorisation réutilise `valueVoucherLine` (règle canonique du revenu) :
 * la caisse et le rapport de ventes ne peuvent pas se contredire sur le prix.
 */
export function computeExpected(
  tickets: readonly CountableTicket[],
  period: Period,
): ExpectedValue {
  let expectedXof = 0;
  let ticketCount = 0;
  let estimatedCount = 0;
  let unknownCount = 0;

  for (const ticket of tickets) {
    if (!isCountableSale(ticket, period)) continue;
    const line = valueVoucherLine(
      ticket.priceXofAtActivation,
      ticket.priceSnapshotSource,
      ticket.currentPlanPriceXof,
    );
    if (line.xof === null) {
      unknownCount += 1;
      continue;
    }
    expectedXof += line.xof;
    ticketCount += 1;
    if (line.source === 'ESTIMATED_FROM_CURRENT_PLAN_PRICE') estimatedCount += 1;
  }

  return { expectedXof, ticketCount, estimatedCount, unknownCount };
}

/**
 * L'écart. Jamais stocké en base : toujours dérivé.
 * Positif = il manque de l'argent au regard des tickets consommés.
 * Négatif = le vendeur a remis plus que la valeur déjà consommée — courant et
 * normal, des tickets vendus n'ont pas encore été utilisés.
 */
export function computeGap(input: {
  expectedXof: number;
  adjustmentXof: number;
  amountXof: number;
}): number {
  return input.expectedXof + input.adjustmentXof - input.amountXof;
}

/** Une remise déjà enregistrée, telle que figée à la saisie. */
export interface ClosedPeriod {
  expectedXof: number;
  adjustmentXof: number;
  amountXof: number;
}

/**
 * Écart cumulé depuis le premier confiage = somme des écarts des périodes
 * closes (sur leurs snapshots, donc un reçu passé ne bouge plus) + écart de la
 * période ouverte. C'est le SEUL chiffre qui converge : l'écart d'une remise
 * isolée ne veut rien dire, à cause du décalage vente/activation.
 */
export function computeCumulativeGap(
  closed: readonly ClosedPeriod[],
  openExpectedXof: number,
): number {
  const closedGap = closed.reduce((sum, p) => sum + computeGap(p), 0);
  return closedGap + openExpectedXof;
}

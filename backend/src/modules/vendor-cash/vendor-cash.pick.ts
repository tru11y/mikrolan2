import { HttpStatus } from '@nestjs/common';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';

/**
 * Prise des tickets « au sommet de la pile » — fonctions PURES.
 * Conception : docs/CAISSE_RAPPROCHEMENT.md §2.3.
 *
 * HYPOTHÈSE PORTANTE, NON VÉRIFIÉE SUR LE TERRAIN (§10, A2-bis) : l'exploitant
 * coupe la liasse par le dessus, dans l'ordre d'impression. Toute la justesse
 * de l'imputation repose là-dessus. Le seul garde-fou est la restitution des
 * codes de début et de fin après chaque confiage, que l'interface impose de
 * lire avant de continuer, et la correction par plage en second rideau.
 */

/** Un ticket candidat, non confié, tel que lu dans l'ordre de la pile. */
export interface PickCandidate {
  id: string;
  seq: number | null;
  code: string;
}

export interface Pick {
  voucherIds: string[];
  quantity: number;
  seqFrom: number | null;
  seqTo: number | null;
  codeFrom: string | null;
  codeTo: string | null;
}

/**
 * Un lot est découpable seulement si ses tickets portent un `seq`, c'est-à-dire
 * s'il a été généré après la migration de caisse. Pour un lot antérieur, ou
 * importé depuis le routeur, l'ordre physique de la liasse est INCONNU :
 * l'inventer imputerait les tickets au mauvais vendeur. On ne propose alors
 * qu'un confiage global.
 */
export function isSplittable(candidates: readonly PickCandidate[]): boolean {
  return candidates.length > 0 && candidates.every((c) => c.seq !== null);
}

/**
 * Prend les `quantity` premiers tickets non confiés, dans l'ordre reçu (qui
 * DOIT être `seq` croissant — c'est l'appelant qui trie en base).
 *
 * @param candidates tickets non confiés du lot, triés par `seq` croissant
 * @param quantity   nombre demandé ; `null` = tout le reste
 */
export function resolvePick(candidates: readonly PickCandidate[], quantity: number | null): Pick {
  const available = candidates.length;
  if (available === 0) {
    throw new BusinessException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      ErrorCode.CASH_NOT_ENOUGH_UNASSIGNED,
      'Tous les tickets de ce lot sont déjà confiés.',
      { available: 0 },
    );
  }

  const wanted = quantity ?? available;

  if (wanted < available && !isSplittable(candidates)) {
    throw new BusinessException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      ErrorCode.CASH_BATCH_NOT_SPLITTABLE,
      "L'ordre des tickets de ce lot n'est pas connu : il ne peut pas être découpé.",
      { available },
    );
  }

  if (wanted > available) {
    throw new BusinessException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      ErrorCode.CASH_NOT_ENOUGH_UNASSIGNED,
      `Il ne reste que ${available} tickets non confiés dans ce lot.`,
      { available },
    );
  }

  const taken = candidates.slice(0, wanted);
  const first = taken[0];
  const last = taken[taken.length - 1];

  return {
    voucherIds: taken.map((c) => c.id),
    quantity: taken.length,
    seqFrom: first.seq,
    seqTo: last.seq,
    codeFrom: first.code,
    codeTo: last.code,
  };
}

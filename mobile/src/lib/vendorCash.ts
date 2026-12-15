/**
 * Logique d'écran du rapprochement de caisse — pur, sans React ni réseau, pour
 * être testé seul. Conception : docs/CAISSE_RAPPROCHEMENT.md.
 *
 * Règle de ton tenue ici comme ailleurs : on affiche un écart, on n'accuse
 * personne. Aucune fonction ne renvoie de jugement, seulement des nombres et
 * des clés de traduction.
 */

export type GapTone = 'muted' | 'warning';

/**
 * Un écart positif est mis en ambre, jamais en rouge : ce n'est pas une
 * erreur, c'est un montant à expliquer. Tout le reste est neutre.
 */
export function gapTone(gapXof: number): GapTone {
  return gapXof > 0 ? 'warning' : 'muted';
}

/** Clé d'aide à afficher sous l'écart, selon son signe. */
export function gapHintKey(gapXof: number): string | null {
  if (gapXof < 0) return 'cash.gapNegativeHint';
  return null;
}

export type AmountResult =
  | { ok: true; value: number }
  | { ok: false; errorKey: string };

const MAX_XOF = 1_000_000_000;

/** Montant remis : entier positif en francs, sans décimale ni séparateur. */
export function parseAmount(input: string): AmountResult {
  const cleaned = input.replace(/\s/g, '');
  if (cleaned === '') return { ok: false, errorKey: 'cash.errAmountInvalid' };
  if (!/^\d+$/.test(cleaned)) return { ok: false, errorKey: 'cash.errAmountInvalid' };
  const value = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(value)) return { ok: false, errorKey: 'cash.errAmountTooLarge' };
  if (value > MAX_XOF) return { ok: false, errorKey: 'cash.errAmountTooLarge' };
  return { ok: true, value };
}

/** Ajustement : entier signé, un « - » initial accepté. */
export function parseAdjustment(input: string): AmountResult {
  const cleaned = input.replace(/\s/g, '').replace(/^−/, '-');
  if (cleaned === '' || cleaned === '-') return { ok: true, value: 0 };
  if (!/^-?\d+$/.test(cleaned)) return { ok: false, errorKey: 'cash.errAmountInvalid' };
  const value = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_XOF) {
    return { ok: false, errorKey: 'cash.errAmountTooLarge' };
  }
  return { ok: true, value };
}

/** Un ajustement non nul sans motif n'est pas traçable : on l'exige. */
export function adjustmentNoteError(adjustmentXof: number, note: string): string | null {
  if (adjustmentXof === 0) return null;
  return note.trim().length === 0 ? 'cash.errNoteRequired' : null;
}

export type QuantityResult =
  | { ok: true; value: number | null }
  | { ok: false; errorKey: string; count?: number };

/**
 * Quantité à confier. `null` = tout le reste, le cas par défaut proposé à
 * l'écran — un exploitant qui ne coupe jamais ses liasses ne voit jamais le
 * découpage.
 */
export function parseQuantity(
  input: string,
  available: number,
  splittable: boolean,
): QuantityResult {
  const cleaned = input.replace(/\s/g, '');
  if (cleaned === '') return { ok: true, value: null };
  if (!/^\d+$/.test(cleaned)) return { ok: false, errorKey: 'cash.errQuantityInvalid' };
  const value = Number.parseInt(cleaned, 10);
  if (value <= 0) return { ok: false, errorKey: 'cash.errQuantityInvalid' };
  if (value > available) {
    return { ok: false, errorKey: 'cash.errQuantityTooLarge', count: available };
  }
  // Lot imprimé avant la mise à jour : l'ordre des tickets n'est pas connu,
  // on ne découpe pas plutôt que d'imputer les tickets au mauvais vendeur.
  if (value < available && !splittable) {
    return { ok: false, errorKey: 'cash.errLegacyBatchSplit' };
  }
  return { ok: true, value };
}

/** Nombre de jours entamés depuis le début de la période ouverte. */
export function periodDays(startIso: string | null, now: Date): number {
  if (!startIso) return 0;
  const start = new Date(startIso).getTime();
  if (Number.isNaN(start)) return 0;
  const elapsed = now.getTime() - start;
  if (elapsed <= 0) return 0;
  return Math.floor(elapsed / 86_400_000) + 1;
}

export interface RangeLabel {
  fromKey: string;
  toKey: string;
}

/**
 * Le confiage restitue les codes de début et de fin pour que l'exploitant
 * vérifie la liasse qu'il tient. C'est le SEUL garde-fou contre une coupure
 * faite dans l'autre sens — l'écran ne doit jamais le sauter.
 * Un lot sans `seq` n'a pas de numéro de rang à afficher.
 */
export function rangeLabelKeys(seqFrom: number | null, seqTo: number | null): RangeLabel {
  const hasSeq = seqFrom !== null && seqTo !== null;
  return hasSeq
    ? { fromKey: 'cash.handoutFromCode', toKey: 'cash.handoutToCode' }
    : { fromKey: 'cash.handoutFromCodeNoSeq', toKey: 'cash.handoutToCodeNoSeq' };
}

/** Mappe un code d'erreur du backend sur une clé de traduction d'écran. */
export function cashErrorKey(errorCode: string | null | undefined): string {
  switch (errorCode) {
    case 'CASH_VENDOR_ROUTER_MISMATCH':
      return 'cash.errVendorNotOnRouter';
    case 'CASH_BATCH_NOT_SPLITTABLE':
      return 'cash.errLegacyBatchSplit';
    case 'CASH_NOT_ENOUGH_UNASSIGNED':
      return 'cash.errQuantityTooLarge';
    case 'CASH_NO_OPEN_PERIOD':
      return 'cash.errNoOpenPeriod';
    case 'CASH_RANGE_UNKNOWN_CODE':
      return 'cash.errRangeUnknown';
    case 'CASH_RANGE_OVERLAPS':
      return 'cash.errRangeOverlap';
    default:
      return 'cash.errSave';
  }
}

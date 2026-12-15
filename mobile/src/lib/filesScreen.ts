import type { BatchRow } from './batchList.ts';

type Translate = (key: string, opts?: Record<string, unknown>) => string;

/** Teintes sémantiques de l'écran Lots, résolues en couleurs par le composant. */
export type BatchTone = 'muted' | 'success' | 'warning' | 'primary' | 'danger';

export type BatchStateInfo = { text: string; tone: BatchTone };

/**
 * Ce qu'un lot raconte en un coup d'œil : « 12 à vendre », « épuisé »,
 * « création en cours »… L'information décisive pour l'opérateur est le
 * nombre encore vendable ; le reste n'arrive qu'à défaut.
 */
export function batchStateInfo(r: BatchRow, t: Translate): BatchStateInfo {
  if (r.archived) return { text: t('rapport.lotSoldOut'), tone: 'muted' };
  if ((r.state === 'completed' || r.state === 'partial') && r.sellable != null) {
    return { text: t('rapport.lotSellable', { count: r.sellable }), tone: 'success' };
  }
  if (r.state === 'completed') return { text: t('rapport.lotReady'), tone: 'success' };
  if (r.state === 'partial') {
    return {
      text: t('rapport.lotPartial', { available: r.available, requested: r.requested }),
      tone: 'warning',
    };
  }
  if (r.state === 'generating') return { text: t('rapport.lotGenerating'), tone: 'primary' };
  if (r.state === 'failed') return { text: t('rapport.lotFailed'), tone: 'danger' };
  return { text: t('rapport.lotEmpty'), tone: 'muted' };
}

/** Un lot n'est distribuable que s'il reste des tickets et que la création est finie. */
export function canDistribute(r: BatchRow): boolean {
  return r.available > 0 && r.state !== 'generating';
}

/** Mois d'un lot, première lettre en capitale (« Décembre 2026 », « Déc. 2026 »). */
export function monthLabel(key: string, lang: string | undefined, style: 'short' | 'long'): string {
  const date = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
  const label = date.toLocaleDateString(lang, { month: style, year: 'numeric' });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Date courte d'un lot : jour, mois et heure, sans l'année (toujours récente). */
export function batchDateLabel(iso: string, lang: string | undefined): string {
  return new Date(iso).toLocaleDateString(lang, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Message d'une suppression : ce qui part, puis ce qui est protégé. Jamais un
 * simple compteur « généré » — l'opérateur doit voir les tickets épargnés.
 */
export function buildDeletionMessage(
  t: Translate,
  eligibleKey: string,
  preview: { eligible: number; keptForHistory: number; connectedNow: number },
): string {
  const lines = [t(eligibleKey, { count: preview.eligible })];
  if (preview.keptForHistory > 0) {
    lines.push(t('fichiers.protectedHistoryLine', { count: preview.keptForHistory }));
  }
  if (preview.connectedNow > 0) {
    lines.push(t('fichiers.protectedConnectedLine', { count: preview.connectedNow }));
  }
  return lines.join('\n\n');
}

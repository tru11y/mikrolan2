import type { VoucherBatch } from './api.ts';
import { lotState, type LotState } from './lotState.ts';

export type BatchSort = 'recent' | 'oldest' | 'largest';

export const BATCH_SORTS: readonly BatchSort[] = ['recent', 'oldest', 'largest'];

export function nextBatchSort(s: BatchSort): BatchSort {
  return BATCH_SORTS[(BATCH_SORTS.indexOf(s) + 1) % BATCH_SORTS.length];
}

const time = (b: Pick<VoucherBatch, 'createdAt'>) => new Date(b.createdAt).getTime();

/** Sorted copy; ties fall back to the most recent first. */
export function sortBatches<B extends Pick<VoucherBatch, 'createdAt' | 'provisionedCount'>>(
  batches: readonly B[],
  sort: BatchSort,
): B[] {
  const out = [...batches];
  if (sort === 'oldest') return out.sort((a, b) => time(a) - time(b));
  if (sort === 'largest') return out.sort((a, b) => b.provisionedCount - a.provisionedCount || time(b) - time(a));
  return out.sort((a, b) => time(b) - time(a));
}

export type BatchRow = {
  id: string;
  routerId: string;
  /** « Journée · 50 tickets » : the plan first, it is what the reader looks for. */
  planName: string;
  available: number;
  /** Tickets to name in the title: those available, or those requested when none is left. */
  titleCount: number;
  /** Tickets encore à vendre, ou null si le serveur ne le dit pas. */
  sellable: number | null;
  archived: boolean;
  requested: number;
  seq: number;
  createdAt: string;
  state: LotState;
};

export function toBatchRow(b: VoucherBatch): BatchRow {
  const { state, available } = lotState(b);
  return {
    id: b.id,
    routerId: b.routerId,
    planName: b.plan.name,
    available,
    titleCount: available > 0 ? available : b.quantity,
    sellable: b.sellableCount ?? null,
    archived: isArchived(b),
    requested: b.quantity,
    seq: b.seq,
    createdAt: b.createdAt,
    state,
  };
}

/** « 2026-12 » : clé de mois locale d'un lot. */
export function monthKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export type MonthOption = { key: string; lots: number };

/** Mois présents, du plus récent au plus ancien, avec leur nombre de lots. */
export function monthOptions(batches: readonly Pick<VoucherBatch, 'createdAt'>[]): MonthOption[] {
  const counts = new Map<string, number>();
  for (const b of batches) {
    const k = monthKey(b.createdAt);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([key, lots]) => ({ key, lots }));
}

export type MonthGroup<B> = { key: string; items: B[]; tickets: number };

/**
 * Lots groupés par mois après tri. Les groupes suivent l'ordre des lots triés,
 * donc « plus anciens » commence par le mois le plus ancien.
 */
export function groupByMonth<B extends Pick<VoucherBatch, 'createdAt' | 'provisionedCount'>>(
  batches: readonly B[],
  sort: BatchSort,
  month: string | null,
): MonthGroup<B>[] {
  const filtered = month ? batches.filter((b) => monthKey(b.createdAt) === month) : batches;
  const groups: MonthGroup<B>[] = [];
  const byKey = new Map<string, MonthGroup<B>>();
  for (const b of sortBatches(filtered, sort)) {
    const k = monthKey(b.createdAt);
    let g = byKey.get(k);
    if (!g) {
      g = { key: k, items: [], tickets: 0 };
      byKey.set(k, g);
      groups.push(g);
    }
    g.items.push(b);
    g.tickets += b.provisionedCount;
  }
  return groups;
}

/** Codes contenant la saisie, sans tenir compte des espaces, tirets ni de la casse. */
export function filterByCode<V extends { code: string }>(vouchers: readonly V[], query: string): V[] {
  const q = query.replace(/[\s-]/g, '').toLowerCase();
  if (!q) return [...vouchers];
  return vouchers.filter((v) => v.code.replace(/[\s-]/g, '').toLowerCase().includes(q));
}

/**
 * Lot épuisé : plus aucun ticket à vendre (tous vendus, expirés, révoqués ou
 * supprimés). Un lot en cours de création ou en échec reste visible : il demande
 * une action. Sans l'information du serveur, rien n'est archivé.
 */
export function isArchived(b: Pick<VoucherBatch, 'status' | 'quantity' | 'voucherCount' | 'provisionedCount' | 'sellableCount'>): boolean {
  if (b.sellableCount === undefined) return false;
  const { state } = lotState(b);
  if (state === 'generating' || state === 'failed') return false;
  return b.sellableCount === 0;
}

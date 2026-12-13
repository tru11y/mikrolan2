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
    requested: b.quantity,
    seq: b.seq,
    createdAt: b.createdAt,
    state,
  };
}

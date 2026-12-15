import type { VoucherBatch } from './api.ts';

type StockBatch = Pick<VoucherBatch, 'planId' | 'sellableCount' | 'plan'>;

export type PlanStock = {
  planId: string;
  name: string;
  priceXof: number;
  count: number;
};

/**
 * Stock vendable regroupé par forfait, du plus fourni au moins fourni.
 * Les forfaits sans ticket restant sont écartés : ils n'aident pas à vendre.
 * Un lot dont le serveur n'envoie pas `sellableCount` est ignoré, sinon le
 * total afficherait moins de tickets qu'il n'en reste réellement.
 */
export function stockByPlan(batches: readonly StockBatch[] | undefined): PlanStock[] {
  if (!batches) return [];
  const byPlan = new Map<string, PlanStock>();
  for (const b of batches) {
    if (b.sellableCount === undefined || b.sellableCount <= 0) continue;
    const seen = byPlan.get(b.planId);
    if (seen) {
      seen.count += b.sellableCount;
      continue;
    }
    byPlan.set(b.planId, {
      planId: b.planId,
      name: b.plan.name,
      priceXof: b.plan.priceXof,
      count: b.sellableCount,
    });
  }
  return [...byPlan.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

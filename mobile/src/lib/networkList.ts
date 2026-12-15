import type { VoucherBatch } from './api.ts';

/** Tickets encore vendables d'un routeur ; `null` si le serveur ne fournit pas encore le compte. */
export function readyTickets(batches: readonly Pick<VoucherBatch, 'sellableCount'>[] | undefined): number | null {
  if (!batches) return null;
  let total = 0;
  for (const b of batches) {
    if (b.sellableCount === undefined) return null;
    total += b.sellableCount;
  }
  return total;
}

/** « 2 routeurs sur 3 » : null quand la formule n'impose pas de limite. */
export function routerQuota(count: number, limit: number | null): { count: number; limit: number; full: boolean } | null {
  if (limit == null) return null;
  return { count, limit, full: count >= limit };
}

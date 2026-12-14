type Health = 'ONLINE' | 'OFFLINE' | 'UNKNOWN' | string;

const RANK: Record<string, number> = { OFFLINE: 0, UNKNOWN: 1, ONLINE: 2 };

/**
 * Routers that need attention first (offline, then unknown, then online),
 * keeping the server's order within each group.
 */
export function orderForAttention<R>(routers: readonly R[], healthOf: (r: R) => Health): R[] {
  return routers
    .map((r, i) => ({ r, i, rank: RANK[healthOf(r)] ?? 1 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.r);
}

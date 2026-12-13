import { keepPreviousData, useQueries } from '@tanstack/react-query';
import { api, type RouterItem } from '@/src/lib/api';

const LIVE_REFRESH_MS = 30_000;

/**
 * Clients connectés par routeur, comme l'écran Routeur les affiche : le compte
 * en direct du routeur (même cache `['router-live', id]`) quand il est joignable
 * à distance, sinon le compteur du serveur. Le compteur seul retarde sur le
 * routeur (13 au lieu de 15 constaté) : deux écrans ne doivent jamais se contredire.
 */
export function useConnectedClients(routers: readonly RouterItem[]) {
  const live = useQueries({
    queries: routers.map((r) => ({
      queryKey: ['router-live', r.id] as const,
      queryFn: () => api.routers.remoteLive(r.id, 'both'),
      enabled: r.mode === 'REMOTE' && r.health === 'ONLINE',
      staleTime: LIVE_REFRESH_MS,
      refetchInterval: LIVE_REFRESH_MS,
      placeholderData: keepPreviousData,
      retry: false,
    })),
  });
  const counters = useQueries({
    queries: routers.map((r) => ({
      queryKey: ['metrics', 'today', r.id] as const,
      queryFn: () => api.metrics.summary('today', r.id),
    })),
  });

  const byRouter = new Map<string, number | null>();
  routers.forEach((r, i) => {
    const liveCount = live[i]?.data?.sessionCount;
    byRouter.set(r.id, liveCount ?? counters[i]?.data?.activeSessions ?? null);
  });
  const known = [...byRouter.values()].filter((n): n is number => n != null);
  const total = known.length === 0 && routers.length > 0 ? null : known.reduce((a, b) => a + b, 0);

  function refetch() {
    live.forEach((q) => void q.refetch());
    counters.forEach((q) => void q.refetch());
  }

  return { byRouter, total, refetch };
}

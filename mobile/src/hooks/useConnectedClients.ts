import { keepPreviousData, useQueries } from '@tanstack/react-query';
import { api, type RouterItem } from '@/src/lib/api';
import { connectedCount, connectedTotal, liveCountUsable } from '@/src/lib/connectedClients';

const LIVE_STALE_MS = 30_000;

/**
 * Clients connectés par routeur, comme l'écran Routeur les affiche : le compte
 * en direct du routeur (même cache `['router-live', id]`) quand il est joignable
 * à distance. Le compteur du serveur retarde sur le routeur (13 au lieu de 15
 * constaté) : il ne sert que pour un routeur distant dont le direct manque.
 * Pas de sondage périodique : relu à l'ouverture de l'écran et au rafraîchissement.
 */
export function useConnectedClients(routers: readonly RouterItem[]) {
  const live = useQueries({
    queries: routers.map((r) => ({
      queryKey: ['router-live', r.id] as const,
      queryFn: () => api.routers.remoteLive(r.id, 'both'),
      enabled: liveCountUsable(r),
      staleTime: LIVE_STALE_MS,
      placeholderData: keepPreviousData,
      retry: false,
    })),
  });
  const counters = useQueries({
    queries: routers.map((r) => ({
      queryKey: ['metrics', 'today', r.id] as const,
      queryFn: () => api.metrics.summary('today', r.id),
      enabled: r.mode === 'REMOTE' && r.health !== 'OFFLINE',
    })),
  });

  const byRouter = new Map<string, number | null>();
  routers.forEach((r, i) => {
    byRouter.set(
      r.id,
      connectedCount(r, live[i]?.data?.sessionCount ?? null, counters[i]?.data?.activeSessions ?? null),
    );
  });

  function refetch() {
    live.forEach((q) => void q.refetch());
    counters.forEach((q) => void q.refetch());
  }

  return { byRouter, total: connectedTotal([...byRouter.values()]), refetch };
}

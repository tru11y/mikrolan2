import { RemotePeerStatus } from '@prisma/client';
import { WireGuardReconciler } from './wireguard-reconciler.service';

type BuildOpts = {
  enabled?: boolean;
  live: Record<string, { latestHandshake: number }>;
  dbPeerKeys: Set<string>;
  removePeer?: jest.Mock;
};

function build(opts: BuildOpts) {
  const { enabled = true, live, dbPeerKeys } = opts;
  const removePeer = opts.removePeer ?? jest.fn().mockResolvedValue(undefined);

  const prisma = {
    remotePeer: {
      findMany: jest.fn(async (args: { where?: Record<string, unknown>; select?: unknown }) => {
        const where = args?.where ?? {};
        // expireStalePending : peers PENDING expirés
        if (where.status === RemotePeerStatus.PENDING) return [];
        // requête orphelins : clés connues parmi les clés live demandées
        if (where.wgPublicKey && typeof where.wgPublicKey === 'object') {
          const keys = (where.wgPublicKey as { in: string[] }).in;
          return keys
            .filter((k) => dbPeerKeys.has(k))
            .map((k) => ({ wgPublicKey: k }));
        }
        // peers ACTIVE du cycle principal
        if (where.status === RemotePeerStatus.ACTIVE) return [];
        return [];
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn().mockResolvedValue({}),
    },
    router: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const events = { publish: jest.fn() };
  const wg = {
    enabled,
    livePeers: jest.fn().mockResolvedValue(live),
    removePeer,
    syncPeers: jest.fn().mockResolvedValue(undefined),
    syncDnat: jest.fn().mockResolvedValue(undefined),
    latestHandshakes: jest.fn().mockResolvedValue({}),
  };
  const tunnel = { closeExpiredSessions: jest.fn().mockResolvedValue(0) };
  const registry = { closeByPeer: jest.fn() };

  const reconciler = new WireGuardReconciler(
    prisma as never,
    events as never,
    wg as never,
    tunnel as never,
    registry as never,
  );
  return { reconciler, wg, removePeer };
}

describe('WireGuardReconciler — orphan peers', () => {
  it('removes a live WG peer with no RemotePeer row (orphan)', async () => {
    const { reconciler, removePeer } = build({
      live: { 'orphan-key': { latestHandshake: 0 }, 'known-key': { latestHandshake: 1 } },
      dbPeerKeys: new Set(['known-key']),
    });
    await reconciler.reconcile();
    expect(removePeer).toHaveBeenCalledWith('orphan-key');
    expect(removePeer).not.toHaveBeenCalledWith('known-key');
  });

  it('never touches a live peer backed by a valid RemotePeer row', async () => {
    const { reconciler, removePeer } = build({
      live: { 'known-key': { latestHandshake: 1 } },
      dbPeerKeys: new Set(['known-key']),
    });
    await reconciler.reconcile();
    expect(removePeer).not.toHaveBeenCalled();
  });

  it('is per-item best-effort: one removal failure does not stop the loop', async () => {
    const removePeer = jest
      .fn()
      .mockRejectedValueOnce(new Error('wg busy'))
      .mockResolvedValue(undefined);
    const { reconciler } = build({
      live: {
        'orphan-a': { latestHandshake: 0 },
        'orphan-b': { latestHandshake: 0 },
      },
      dbPeerKeys: new Set(),
      removePeer,
    });
    await expect(reconciler.reconcile()).resolves.toBeUndefined();
    expect(removePeer).toHaveBeenCalledWith('orphan-a');
    expect(removePeer).toHaveBeenCalledWith('orphan-b');
  });

  it('does nothing when WireGuard is disabled', async () => {
    const { reconciler, wg, removePeer } = build({
      enabled: false,
      live: { 'orphan-key': { latestHandshake: 0 } },
      dbPeerKeys: new Set(),
    });
    await reconciler.reconcile();
    expect(wg.livePeers).not.toHaveBeenCalled();
    expect(removePeer).not.toHaveBeenCalled();
  });
});

describe('WireGuardReconciler — countOrphans (observabilité)', () => {
  it('compte les orphelins sans rien supprimer', async () => {
    const { reconciler, removePeer } = build({
      live: {
        'orphan-a': { latestHandshake: 0 },
        'orphan-b': { latestHandshake: 0 },
        'known-key': { latestHandshake: 1 },
      },
      dbPeerKeys: new Set(['known-key']),
    });
    expect(await reconciler.countOrphans()).toBe(2);
    expect(removePeer).not.toHaveBeenCalled();
  });

  it('retourne 0 quand WireGuard est désactivé (état indéterminé, pas de fausse alerte)', async () => {
    const { reconciler, wg } = build({
      enabled: false,
      live: { 'orphan-key': { latestHandshake: 0 } },
      dbPeerKeys: new Set(),
    });
    expect(await reconciler.countOrphans()).toBe(0);
    expect(wg.livePeers).not.toHaveBeenCalled();
  });
});

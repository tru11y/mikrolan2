import { AccessMode } from '@prisma/client';
import { WireGuardReconciler } from './wireguard-reconciler.service';

function build(syncFailCount: number, handshakeAgeS: number) {
  const now = Date.now();
  const peer = {
    id: 'p1',
    wgPublicKey: 'k1',
    wgIp: '10.20.0.2',
    allocatedPort: 41000,
    routerId: 'r1',
    webfigPort: 80,
    sshPort: 22,
    winboxPort: 8291,
    accessOpenUntil: new Date(now + 60_000),
    accessSourceIp: '1.2.3.4',
    accessMode: AccessMode.DIRECT,
  };
  const prisma = {
    remotePeer: {
      // 1: expireStalePending (stale PENDING), 2: peers ACTIVE, 3: pendingWanted (PENDING non expirés, inclus dans syncPeers)
      findMany: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([peer]).mockResolvedValueOnce([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn().mockResolvedValue({}),
    },
    router: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ health: 'ONLINE', tenantId: 't', identity: 'x', alias: null, syncFailCount }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const events = { publish: jest.fn() };
  const wg = {
    syncPeers: jest.fn().mockResolvedValue(undefined),
    syncDnat: jest.fn().mockResolvedValue(undefined),
    latestHandshakes: jest.fn().mockResolvedValue({ k1: Math.floor(now / 1000) - handshakeAgeS }),
  };
  const tunnel = { closeExpiredSessions: jest.fn().mockResolvedValue(0) };
  const registry = { closeByPeer: jest.fn() };
  const reconciler = new WireGuardReconciler(prisma as never, events as never, wg as never, tunnel as never, registry as never);
  return { reconciler, prisma };
}

describe('WireGuardReconciler — santé API vs handshake', () => {
  it('handshake frais + syncFailCount >= seuil ⇒ DEGRADED (pas ONLINE)', async () => {
    const { reconciler, prisma } = build(5, 10);
    await reconciler.reconcile();
    expect(prisma.router.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ health: 'DEGRADED' }) }),
    );
  });

  it('handshake frais + compteur sous le seuil ⇒ ONLINE', async () => {
    const { reconciler, prisma } = build(1, 10);
    await reconciler.reconcile();
    expect(prisma.router.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ health: 'ONLINE' }) }),
    );
  });

  it('handshake périmé ⇒ OFFLINE même si API a échoué', async () => {
    const { reconciler, prisma } = build(5, 9999);
    await reconciler.reconcile();
    expect(prisma.router.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ health: 'OFFLINE' }) }),
    );
  });
});

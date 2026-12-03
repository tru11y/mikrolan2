import { TenantPurgeService } from './tenant-purge.service';

describe('TenantPurgeService.purgeTenant', () => {
  const calls: string[] = [];

  const tx = new Proxy(
    {},
    {
      get: (_t, model: string) => ({
        deleteMany: jest.fn(async () => {
          calls.push(`${model}.deleteMany`);
          return { count: 2 };
        }),
        delete: jest.fn(async () => {
          calls.push(`${model}.delete`);
          return {};
        }),
      }),
    },
  );

  // Les grosses tables (session, voucher) sont vidées hors transaction : findMany
  // renvoie vide d'emblée → la boucle de drainage s'arrête sans rien supprimer.
  const emptyChunkDelegate = {
    findMany: jest.fn(async () => [] as { id: string }[]),
    deleteMany: jest.fn(async () => ({ count: 0 })),
  };

  const prisma = {
    session: emptyChunkDelegate,
    voucher: emptyChunkDelegate,
    $transaction: jest.fn(async (fn: (c: unknown) => Promise<void>) => fn(tx)),
  };
  const routers = { teardownTenantRemoteAccess: jest.fn().mockResolvedValue(undefined) };
  const rgpdExport = { exportTenant: jest.fn().mockResolvedValue('/exports/tenant-t1.json') };

  beforeEach(() => {
    calls.length = 0;
    jest.clearAllMocks();
  });

  function build() {
    return new TenantPurgeService(prisma as any, routers as any, rgpdExport as any);
  }

  it('exporte puis coupe WireGuard avant la transaction puis supprime la ligne tenant en dernier', async () => {
    const order: string[] = [];
    rgpdExport.exportTenant.mockImplementation(async () => {
      order.push('export');
      return '/exports/tenant-t1.json';
    });
    routers.teardownTenantRemoteAccess.mockImplementation(async () => {
      order.push('wg-teardown');
    });
    prisma.$transaction.mockImplementation(async (fn: (c: unknown) => Promise<void>) => {
      order.push('tx-start');
      await fn(tx);
    });

    const res = await build().purgeTenant('t1');

    expect(order).toEqual(['export', 'wg-teardown', 'tx-start']);
    expect(calls[calls.length - 1]).toBe('tenant.delete');
    expect(res.exportPath).toBe('/exports/tenant-t1.json');
  });

  it('supprime les enfants FK (ticketMessage, remotePeer, user) avant le tenant', async () => {
    await build().purgeTenant('t1');
    const tenantIdx = calls.indexOf('tenant.delete');
    for (const child of ['ticketMessage.deleteMany', 'remotePeer.deleteMany', 'router.deleteMany', 'user.deleteMany']) {
      expect(calls.indexOf(child)).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(child)).toBeLessThan(tenantIdx);
    }
    // FK RESTRICT : les sessions de tunnel doivent partir avant leur peer.
    expect(calls.indexOf('remoteTunnelSession.deleteMany')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('remoteTunnelSession.deleteMany')).toBeLessThan(calls.indexOf('remotePeer.deleteMany'));
  });

  it('agrège les compteurs de lignes supprimées par table', async () => {
    const res = await build().purgeTenant('t1');
    expect(res.counts.user).toBe(2);
    expect(res.counts.tenant).toBe(1);
  });
});

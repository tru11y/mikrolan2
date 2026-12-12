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

  it('retire les commandes en ligne et le compte marchand avant les forfaits, routeurs et tenant qu\'ils référencent', async () => {
    await build().purgeTenant('t1');
    const at = (call: string) => calls.indexOf(call);
    expect(at('ticketOrder.deleteMany')).toBeGreaterThanOrEqual(0);
    expect(at('merchantAccount.deleteMany')).toBeGreaterThanOrEqual(0);
    for (const parent of ['plan.deleteMany', 'router.deleteMany', 'tenant.delete']) {
      expect(at('ticketOrder.deleteMany')).toBeLessThan(at(parent));
    }
    expect(at('merchantAccount.deleteMany')).toBeLessThan(at('tenant.delete'));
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

describe('TenantPurgeService.previewPurge', () => {
  const countCalls: string[] = [];
  const mutationCalls: string[] = [];

  // Toute table ciblée répond count()=3, sauf tenant=1 (la ligne elle-même).
  // Les méthodes mutantes sont présentes mais tracées : le test échoue si l'une
  // est appelée.
  const prisma = new Proxy(
    {},
    {
      get: (_t, model: string) => ({
        count: jest.fn(async () => {
          countCalls.push(model);
          return model === 'tenant' ? 1 : 3;
        }),
        deleteMany: jest.fn(async () => {
          mutationCalls.push(`${model}.deleteMany`);
          return { count: 0 };
        }),
        delete: jest.fn(async () => {
          mutationCalls.push(`${model}.delete`);
          return {};
        }),
        findMany: jest.fn(async () => {
          mutationCalls.push(`${model}.findMany`);
          return [] as { id: string }[];
        }),
      }),
    },
  );
  const routers = { teardownTenantRemoteAccess: jest.fn() };
  const rgpdExport = { exportTenant: jest.fn() };

  beforeEach(() => {
    countCalls.length = 0;
    mutationCalls.length = 0;
    jest.clearAllMocks();
  });

  function build() {
    return new TenantPurgeService(prisma as any, routers as any, rgpdExport as any);
  }

  it('n\'appelle QUE des count() : aucune mutation, pas de teardown WG, pas d\'export', async () => {
    await build().previewPurge('t1');
    expect(mutationCalls).toEqual([]);
    expect(routers.teardownTenantRemoteAccess).not.toHaveBeenCalled();
    expect(rgpdExport.exportTenant).not.toHaveBeenCalled();
    expect(countCalls.length).toBeGreaterThan(0);
  });

  it('couvre les mêmes tables que purgeTenant (dont relations) et agrège le total', async () => {
    const res = await build().previewPurge('t1');
    for (const table of ['session', 'voucher', 'ticketMessage', 'remoteTunnelSession', 'remotePeer', 'router', 'refreshToken', 'user', 'tenant']) {
      expect(countCalls).toContain(table);
    }
    expect(res.counts.user).toBe(3);
    expect(res.counts.tenant).toBe(1);
    expect(res.total).toBe(Object.values(res.counts).reduce((s, n) => s + n, 0));
  });

  it('omet les tables vides (count=0)', async () => {
    const empty = {
      count: jest.fn(async () => 0),
    };
    const emptyPrisma = new Proxy({}, { get: () => empty });
    const res = new TenantPurgeService(emptyPrisma as any, routers as any, rgpdExport as any);
    const out = await res.previewPurge('t1');
    expect(out.counts).toEqual({});
    expect(out.total).toBe(0);
  });
});

import { TenantPurgeService } from './tenant-purge.service';

describe('TenantPurgeService.purgeTenant', () => {
  const calls: string[] = [];

  const tx = new Proxy(
    {},
    {
      get: (_t, model: string) => ({
        deleteMany: jest.fn(async () => {
          calls.push(`${model}.deleteMany`);
          return { count: 0 };
        }),
        delete: jest.fn(async () => {
          calls.push(`${model}.delete`);
          return {};
        }),
      }),
    },
  );

  const prisma = {
    $transaction: jest.fn(async (fn: (c: unknown) => Promise<void>) => fn(tx)),
  };
  const routers = { teardownTenantRemoteAccess: jest.fn().mockResolvedValue(undefined) };

  beforeEach(() => {
    calls.length = 0;
    jest.clearAllMocks();
  });

  function build() {
    return new TenantPurgeService(prisma as any, routers as any);
  }

  it('coupe WireGuard avant la transaction puis supprime la ligne tenant en dernier', async () => {
    const order: string[] = [];
    routers.teardownTenantRemoteAccess.mockImplementation(async () => {
      order.push('wg-teardown');
    });
    prisma.$transaction.mockImplementation(async (fn: (c: unknown) => Promise<void>) => {
      order.push('tx-start');
      await fn(tx);
    });

    await build().purgeTenant('t1');

    expect(order).toEqual(['wg-teardown', 'tx-start']);
    expect(calls[calls.length - 1]).toBe('tenant.delete');
  });

  it('supprime les enfants FK (ticketMessage, remotePeer, user) avant le tenant', async () => {
    await build().purgeTenant('t1');
    const tenantIdx = calls.indexOf('tenant.delete');
    for (const child of ['ticketMessage.deleteMany', 'remotePeer.deleteMany', 'router.deleteMany', 'user.deleteMany']) {
      expect(calls.indexOf(child)).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(child)).toBeLessThan(tenantIdx);
    }
  });
});

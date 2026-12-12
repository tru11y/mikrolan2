import { VoucherStatus, SessionStatus } from '@prisma/client';
import { MetricsService } from './metrics.service';
import * as tenantCtx from '../../common/context/tenant-context';

const mockPrisma = {
  voucher: { findMany: jest.fn(), count: jest.fn() },
  session: { count: jest.fn() },
  routerLink: { count: jest.fn() },
  paymentIntent: { count: jest.fn() },
  remoteTunnelSession: { count: jest.fn() },
  remotePeer: { count: jest.fn() },
};

const mockRevenue = {
  computeRevenue: jest.fn(),
  revenueByPlan: jest.fn(),
};

function buildService() {
  return new MetricsService(mockPrisma as any, mockRevenue as any);
}

const emptyRevenue = (overrides: Partial<Record<string, unknown>> = {}) => ({
  revenueXof: 0,
  salesCount: 0,
  valuedSalesCount: 0,
  averageSaleXof: 0,
  exactRevenueXof: 0,
  estimatedRevenueXof: 0,
  unknownSalesCount: 0,
  dataQuality: 'NO_DATA',
  period: { from: '', to: '' },
  timezone: 'Africa/Abidjan',
  lastCalculatedAt: new Date().toISOString(),
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest
    .spyOn(tenantCtx, 'getTenantContext')
    .mockReturnValue({ tenantId: 't1', userId: 'u1', role: 'ADMIN' as never });
  mockRevenue.computeRevenue.mockResolvedValue(emptyRevenue());
  mockRevenue.revenueByPlan.mockResolvedValue([]);
});

describe('MetricsService.summary', () => {
  it('delegates revenue to RevenueService — never recomputes it from Plan.priceXof itself', async () => {
    mockPrisma.voucher.count.mockResolvedValue(5);
    mockPrisma.session.count.mockResolvedValue(1);
    mockRevenue.computeRevenue
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 400, valuedSalesCount: 2 }))
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 0 }));

    const result = await buildService().summary({ period: '30d' });

    expect(result.revenueXof).toBe(400);
    expect(result.ticketsUsed).toBe(2);
    expect(result.ticketsGenerated).toBe(5);
    expect(result.activeSessions).toBe(1);
    expect(mockPrisma.voucher.findMany).not.toHaveBeenCalled();
  });

  it('ticketsGenerated counts on createdAt regardless of revenue status (distinct KPI)', async () => {
    mockPrisma.voucher.count.mockResolvedValue(3);
    mockPrisma.session.count.mockResolvedValue(0);

    const result = await buildService().summary({ period: '7d' });

    expect(result.ticketsGenerated).toBe(3);
    expect(mockPrisma.voucher.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: expect.any(Object),
          status: { not: VoucherStatus.REVOKED },
        }),
      }),
    );
  });

  it('calculates trend percentage vs previous period from RevenueService results', async () => {
    mockPrisma.voucher.count.mockResolvedValue(0);
    mockPrisma.session.count.mockResolvedValue(0);
    mockRevenue.computeRevenue
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 1000 }))
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 500, valuedSalesCount: 5 }));

    const result = await buildService().summary({ period: '30d' });
    expect(result.trendPct).toBe(100);
  });

  it('trend is null when previous period has fewer than 5 sales (no +2064% on a tiny base)', async () => {
    mockPrisma.voucher.count.mockResolvedValue(0);
    mockPrisma.session.count.mockResolvedValue(0);
    mockRevenue.computeRevenue
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 54100 }))
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 2500, valuedSalesCount: 4 }));

    const result = await buildService().summary({ period: '30d' });
    expect(result.trendPct).toBeNull();
  });

  it('trend is null when no previous revenue', async () => {
    mockPrisma.voucher.count.mockResolvedValue(0);
    mockPrisma.session.count.mockResolvedValue(0);
    mockRevenue.computeRevenue
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 200 }))
      .mockResolvedValueOnce(emptyRevenue({ revenueXof: 0 }));

    const result = await buildService().summary({ period: 'today' });
    expect(result.trendPct).toBeNull();
  });

  it('exposes byPlan straight from RevenueService.revenueByPlan', async () => {
    mockPrisma.voucher.count.mockResolvedValue(0);
    mockPrisma.session.count.mockResolvedValue(0);
    mockRevenue.revenueByPlan.mockResolvedValue([
      { planId: 'p1', planName: '1h', sold: 2, revenueXof: 400 },
      { planId: 'p2', planName: '24h', sold: 1, revenueXof: 500 },
    ]);

    const result = await buildService().summary({ period: '7d' });
    expect(result.byPlan).toHaveLength(2);
    const p2 = result.byPlan.find((b) => b.planId === 'p2');
    expect(p2?.sold).toBe(1);
    expect(p2?.revenueXof).toBe(500);
    expect(p2?.priceXof).toBe(500); // revenueXof / sold, average display price
  });

  it('throws when no tenant context is open', async () => {
    jest.spyOn(tenantCtx, 'getTenantContext').mockReturnValue(undefined);
    await expect(buildService().summary({ period: '30d' })).rejects.toThrow(
      'Contexte tenant manquant',
    );
  });
});

describe('MetricsService.recentClients', () => {
  it('returns recent redeemed vouchers with online flag', async () => {
    const service = buildService();
    const now = new Date();
    mockPrisma.voucher.findMany.mockResolvedValue([
      {
        id: 'v1',
        code: 'ABC123',
        status: VoucherStatus.ACTIVE,
        usedAt: now,
        plan: { name: '1h', priceXof: 200 },
        router: { identity: 'R1', alias: null },
        sessions: [
          {
            macAddress: 'AA:BB:CC',
            ipAddress: '10.0.0.1',
            status: SessionStatus.ACTIVE,
            lastSeenAt: now,
            startedAt: now,
          },
        ],
      },
    ]);

    const result = await service.recentClients({ limit: 10 });
    expect(result[0].online).toBe(true);
    expect(result[0].routerName).toBe('R1');
  });

  it('online is false when lastSeenAt > 3 min ago', async () => {
    const service = buildService();
    const old = new Date(Date.now() - 5 * 60 * 1000);
    mockPrisma.voucher.findMany.mockResolvedValue([
      {
        id: 'v1',
        code: 'XYZ',
        status: VoucherStatus.USED,
        usedAt: old,
        plan: { name: '1h', priceXof: 200 },
        router: { identity: 'R1', alias: 'MyRouter' },
        sessions: [
          {
            macAddress: null,
            ipAddress: null,
            status: SessionStatus.ACTIVE,
            lastSeenAt: old,
            startedAt: old,
          },
        ],
      },
    ]);

    const result = await service.recentClients({ limit: 10 });
    expect(result[0].online).toBe(false);
    expect(result[0].routerName).toBe('MyRouter');
  });
});

describe('MetricsService.health', () => {
  beforeEach(() => {
    mockPrisma.routerLink.count.mockResolvedValue(0);
    mockPrisma.paymentIntent.count.mockResolvedValue(0);
    mockPrisma.remoteTunnelSession.count.mockResolvedValue(0);
    mockPrisma.remotePeer.count.mockResolvedValue(0);
  });

  it('throws when no tenant context is open', async () => {
    jest.spyOn(tenantCtx, 'getTenantContext').mockReturnValue(undefined);
    await expect(buildService().health()).rejects.toThrow('Contexte tenant manquant');
  });

  it('scopes every counter to the current tenant', async () => {
    await buildService().health();
    for (const m of [
      mockPrisma.routerLink.count,
      mockPrisma.paymentIntent.count,
      mockPrisma.remoteTunnelSession.count,
      mockPrisma.remotePeer.count,
    ]) {
      expect(m).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ tenantId: 't1' }) }),
      );
    }
  });

  it('RADIUS divergence = ACTIVE links fully ready but holding non-distributable vouchers', async () => {
    mockPrisma.routerLink.count.mockResolvedValue(2);
    const result = await buildService().health();
    expect(result.radiusProvisioningDivergence).toBe(2);
    expect(mockPrisma.routerLink.count).toHaveBeenCalledWith({
      where: {
        tenantId: 't1',
        status: 'ACTIVE',
        routers: { some: {}, every: { radiusReadyAt: { not: null } } },
        vouchers: { some: { radiusDistributable: false } },
      },
    });
  });

  it('counts only PENDING payments older than 15 min', async () => {
    mockPrisma.paymentIntent.count.mockResolvedValue(3);
    const result = await buildService().health();
    expect(result.stalePendingPayments).toBe(3);
    const arg = mockPrisma.paymentIntent.count.mock.calls[0][0];
    expect(arg.where.status).toBe('PENDING');
    const threshold = arg.where.createdAt.lt as Date;
    const deltaMs = Date.now() - threshold.getTime();
    expect(deltaMs).toBeGreaterThanOrEqual(15 * 60 * 1000 - 2000);
    expect(deltaMs).toBeLessThanOrEqual(15 * 60 * 1000 + 2000);
  });

  it('counts active tunnel sessions (connected, not closed, not expired)', async () => {
    mockPrisma.remoteTunnelSession.count.mockResolvedValue(4);
    const result = await buildService().health();
    expect(result.activeTunnelSessions).toBe(4);
    const where = mockPrisma.remoteTunnelSession.count.mock.calls[0][0].where;
    expect(where.connectedAt).toEqual({ not: null });
    expect(where.closedAt).toBeNull();
    expect(where.expiresAt.gt).toBeInstanceOf(Date);
  });

  it('counts active (non-revoked) remote peers', async () => {
    mockPrisma.remotePeer.count.mockResolvedValue(5);
    const result = await buildService().health();
    expect(result.activeRemotePeers).toBe(5);
    expect(mockPrisma.remotePeer.count).toHaveBeenCalledWith({
      where: { tenantId: 't1', status: 'ACTIVE', revokedAt: null },
    });
  });
});

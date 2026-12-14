import { AccountingService } from './accounting.service';
import { RevenueService } from '../revenue/revenue.service';
import * as tenantCtx from '../../common/context/tenant-context';

const mockPrisma = {
  voucher: { findMany: jest.fn() },
  invoice: { findMany: jest.fn(), count: jest.fn(), create: jest.fn() },
  router: { findMany: jest.fn() },
};

// `summarizeQuality` reste la vraie implémentation (logique métier partagée,
// pas remockée ici) — seul `listActivations` (la requête DB) est simulé.
const revenue = new RevenueService({} as never);

describe('AccountingService', () => {
  let service: AccountingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AccountingService(mockPrisma as never, revenue);
    jest
      .spyOn(tenantCtx, 'getTenantContext')
      .mockReturnValue({ tenantId: 't1', userId: 'u1', role: 'ADMIN' as never });
  });

  describe('revenueByPeriod', () => {
    it('returns monthly buckets sorted chronologically, sourced from RevenueService', async () => {
      jest.spyOn(revenue, 'listActivations').mockResolvedValue([
        { usedAt: new Date('2026-03-10'), routerId: 'r1', planId: 'p1', xof: 500, source: 'EXACT' },
        { usedAt: new Date('2026-03-20'), routerId: 'r1', planId: 'p1', xof: 300, source: 'EXACT' },
        { usedAt: new Date('2026-01-05'), routerId: 'r1', planId: 'p1', xof: 1000, source: 'EXACT' },
      ]);

      const result = await service.revenueByPeriod(6);

      expect(result).toHaveLength(2);
      expect(result[0].month).toBe('Janvier');
      expect(result[0].totalXof).toBe(1000);
      expect(result[0].transactionCount).toBe(1);
      expect(result[0].dataQuality).toBe('EXACT');
      expect(result[1].month).toBe('Mars');
      expect(result[1].totalXof).toBe(800);
      expect(result[1].transactionCount).toBe(2);
      expect(mockPrisma.voucher.findMany).not.toHaveBeenCalled();
    });

    it('returns empty array when no data', async () => {
      jest.spyOn(revenue, 'listActivations').mockResolvedValue([]);
      const result = await service.revenueByPeriod(12);
      expect(result).toEqual([]);
    });

    it('la fenêtre démarre le 1er du mois sans débordement de date (regression audit-p3 accounting)', async () => {
      // Un 31 : setMonth AVANT setDate déborderait (« 31 nov » → 1er déc).
      jest.useFakeTimers().setSystemTime(new Date('2026-12-31T12:00:00Z'));
      const spy = jest.spyOn(revenue, 'listActivations').mockResolvedValue([]);
      await service.revenueByPeriod(1);
      const from = spy.mock.calls[0][0].from as Date;
      expect(from.getDate()).toBe(1);
      // 1 mois avant décembre = novembre (mois index 10), jamais décembre.
      expect(from.getMonth()).toBe(10);
      jest.useRealTimers();
    });

    it('throws when no tenant context is open', async () => {
      jest.spyOn(tenantCtx, 'getTenantContext').mockReturnValue(undefined);
      await expect(service.revenueByPeriod(6)).rejects.toThrow('Contexte tenant manquant');
    });

    it('expose la qualité par bucket mensuel (audit/55 étape 6 — plus jamais perdue)', async () => {
      jest.spyOn(revenue, 'listActivations').mockResolvedValue([
        { usedAt: new Date('2026-03-10'), routerId: 'r1', planId: 'p1', xof: 500, source: 'EXACT' },
        { usedAt: new Date('2026-03-12'), routerId: 'r1', planId: 'p1', xof: 300, source: 'ESTIMATED_FROM_CURRENT_PLAN_PRICE' },
        { usedAt: new Date('2026-03-14'), routerId: 'r1', planId: 'p1', xof: null, source: 'UNKNOWN' },
      ]);
      const result = await service.revenueByPeriod(6);
      expect(result).toHaveLength(1);
      expect(result[0].exactXof).toBe(500);
      expect(result[0].estimatedXof).toBe(300);
      expect(result[0].unknownSalesCount).toBe(1);
      expect(result[0].dataQuality).toBe('INCOMPLETE');
    });
  });

  describe('revenueByRouter', () => {
    it('groups by router sorted by revenue desc, sourced from RevenueService', async () => {
      jest.spyOn(revenue, 'listActivations').mockResolvedValue([
        { usedAt: new Date(), routerId: 'r1', planId: 'p1', xof: 500, source: 'EXACT' },
        { usedAt: new Date(), routerId: 'r2', planId: 'p1', xof: 2000, source: 'EXACT' },
        { usedAt: new Date(), routerId: 'r1', planId: 'p1', xof: 500, source: 'EXACT' },
      ]);
      mockPrisma.router.findMany.mockResolvedValue([
        { id: 'r1', identity: 'R1', alias: 'Café' },
        { id: 'r2', identity: 'R2', alias: null },
      ]);

      const result = await service.revenueByRouter();

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual(
        expect.objectContaining({
          routerId: 'r2',
          routerName: 'R2',
          totalXof: 2000,
          transactionCount: 1,
          dataQuality: 'EXACT',
        }),
      );
      expect(result[1]).toEqual(
        expect.objectContaining({
          routerId: 'r1',
          routerName: 'Café',
          totalXof: 1000,
          transactionCount: 2,
        }),
      );
    });
  });

  describe('invoices', () => {
    it('returns paginated results with correct InvoiceItem shape', async () => {
      const created = new Date('2026-06-15');
      mockPrisma.invoice.findMany.mockResolvedValue([
        {
          id: 'inv-1',
          amount: 5000,
          status: 'PAID',
          paidAt: created,
          createdAt: created,
          billingPeriod: 'MONTHLY',
          periodDays: 30,
          idempotencyKey: 'k1',
        },
      ]);
      mockPrisma.invoice.count.mockResolvedValue(1);

      const result = await service.invoices(1, 20);

      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.items).toHaveLength(1);

      const item = result.items[0];
      expect(item.id).toBe('inv-1');
      expect(item.status).toBe('PAID');
      expect(item.subtotalXof).toBe(5000);
      expect(item.taxXof).toBe(0);
      expect(item.totalXof).toBe(5000);
      expect(item.number).toMatch(/^INV-2026-/);
      expect(item.createdAt).toBe(created.toISOString());
      // Période ACHETÉE : du createdAt au createdAt + periodDays (jamais avant).
      expect(item.periodStart).toBe(created.toISOString());
      const expectedEnd = new Date(created);
      expectedEnd.setDate(expectedEnd.getDate() + 30);
      expect(item.periodEnd).toBe(expectedEnd.toISOString());
    });

    it('mappe les statuts honnêtement : REFUNDED/FAILED non masqués (regression audit-p3 accounting-status)', async () => {
      const created = new Date('2026-06-15');
      mockPrisma.invoice.findMany.mockResolvedValue([
        { id: 'r', amount: 5000, status: 'REFUNDED', paidAt: created, createdAt: created, billingPeriod: 'MONTHLY', periodDays: 30, idempotencyKey: 'k' },
        { id: 'f', amount: 5000, status: 'FAILED', paidAt: null, createdAt: created, billingPeriod: 'MONTHLY', periodDays: 30, idempotencyKey: 'k2' },
      ]);
      mockPrisma.invoice.count.mockResolvedValue(2);
      const result = await service.invoices(1, 20);
      expect(result.items.find((i) => i.id === 'r')!.status).toBe('REFUNDED');
      expect(result.items.find((i) => i.id === 'f')!.status).toBe('FAILED');
    });

    it('scopes queries to the ambient tenant and never selects/exposes idempotencyKey', async () => {
      mockPrisma.invoice.findMany.mockResolvedValue([]);
      mockPrisma.invoice.count.mockResolvedValue(0);

      const result = await service.invoices(1, 20);

      expect(mockPrisma.invoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 't1' } }),
      );
      expect(mockPrisma.invoice.count).toHaveBeenCalledWith({ where: { tenantId: 't1' } });

      const [[findManyArgs]] = mockPrisma.invoice.findMany.mock.calls;
      expect(findManyArgs.select).not.toHaveProperty('idempotencyKey');
      expect(JSON.stringify(result)).not.toContain('idempotencyKey');
    });

    it('throws when no tenant context is open', async () => {
      jest.spyOn(tenantCtx, 'getTenantContext').mockReturnValue(undefined);
      await expect(service.invoices(1, 20)).rejects.toThrow('Contexte tenant manquant');
    });
  });

});

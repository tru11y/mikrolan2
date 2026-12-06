import { makeEventLogStub } from '../../common/testing/event-log.stub';
import {
  BillingPeriod,
  PaymentStatus,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import { SubscriptionsService } from './subscriptions.service';

// Régression corruption comptable : une facture d'abonnement a toujours un
// tierId, une facture AccountingService.generateInvoice a tierId=null. Les
// sélections « dernière PENDING du tenant » doivent être bornées aux factures
// d'abonnement (tierId non nul) sous peine d'écraser / solder une facture
// comptable (CA faussé, activation bloquée).

const mockPrisma: Record<string, any> = {
  subscription: { findUnique: jest.fn(), update: jest.fn() },
  invoice: {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  },
  tenant: {
    findUnique: jest.fn().mockResolvedValue({ id: 't1', name: 'TestCo' }),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  },
  notification: { create: jest.fn().mockResolvedValue({ id: 'notif1' }) },
  subscriptionTier: { findUnique: jest.fn() },
  remotePeer: { updateMany: jest.fn() },
  router: { updateMany: jest.fn() },
  auditLog: { create: jest.fn() },
  $transaction: jest.fn((fn: (tx: any) => Promise<unknown>) => fn(mockPrisma)),
};

const mockTiers = {
  getByKeyOrThrow: jest.fn().mockResolvedValue({ id: 'tier1', key: 'starter', name: 'Starter', monthlyXof: 5000, routerLimit: 3 }),
  defaultUpgradeTier: jest.fn().mockResolvedValue({ id: 'tier1', key: 'starter', name: 'Starter', monthlyXof: 5000, routerLimit: 3 }),
};
const mockEvents = { publish: jest.fn(), publishPlatform: jest.fn() };
const mockNotifications = { sendPushToTenant: jest.fn() };

function buildService() {
  return new SubscriptionsService(
    mockPrisma as any,
    mockTiers as any,
    mockEvents as any,
    mockNotifications as any,
    makeEventLogStub() as any,
  );
}

const TIER_FILTER = expect.objectContaining({ tierId: { not: null } });

beforeEach(() => jest.clearAllMocks());

describe('SubscriptionsService — sélection PENDING bornée aux factures d\'abonnement (régression comptable)', () => {
  it('requestUpgrade ne considère que les PENDING tierId non nul (jamais une facture comptable)', async () => {
    const service = buildService();
    // Tenant FREE : pas de contrôle de downgrade.
    mockPrisma.subscription.findUnique.mockResolvedValue({
      plan: SubscriptionPlan.FREE,
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: null,
      tier: null,
    });
    // Aucune PENDING d'abonnement → une nouvelle facture est créée.
    mockPrisma.invoice.findFirst.mockResolvedValue(null);
    mockPrisma.invoice.create.mockResolvedValue({ id: 'inv-new', note: null });

    await service.requestUpgrade('t1', 'u1', undefined, 'starter', BillingPeriod.MONTHLY);

    expect(mockPrisma.invoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: TIER_FILTER }),
    );
    // La facture comptable n'est pas réécrite : on crée au lieu d'update.
    expect(mockPrisma.invoice.create).toHaveBeenCalled();
    expect(mockPrisma.invoice.update).not.toHaveBeenCalled();
  });

  it('activate() sans invoiceId sélectionne une PENDING tierId non nul', async () => {
    const service = buildService();
    mockPrisma.subscription.findUnique.mockResolvedValue({ tierId: 'tier1', billingPeriod: BillingPeriod.MONTHLY, currentPeriodEnd: null });
    mockPrisma.invoice.findFirst.mockResolvedValue({ id: 'inv-sub', tierId: 'tier1', billingPeriod: BillingPeriod.MONTHLY, periodDays: 30, tier: { name: 'Starter' } });
    mockPrisma.invoice.updateMany.mockResolvedValue({ count: 1 });

    await service.activate('t1', 'actor1');

    expect(mockPrisma.invoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: TIER_FILTER }),
    );
  });

  it('activate() sans facture d\'abonnement ne solde que les PENDING tierId non nul (facture comptable préservée)', async () => {
    const service = buildService();
    // sub.tierId présent → pas de PRO_TIER_REQUIRED ; invoice null → branche updateMany globale.
    mockPrisma.subscription.findUnique.mockResolvedValue({ tierId: 'tier1', billingPeriod: BillingPeriod.MONTHLY, currentPeriodEnd: null });
    mockPrisma.invoice.findFirst.mockResolvedValue(null);

    await service.activate('t1', 'actor1', 30);

    expect(mockPrisma.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: TIER_FILTER,
        data: expect.objectContaining({ status: PaymentStatus.PAID }),
      }),
    );
    // Garde-fou : jamais d'updateMany PENDING sans le filtre tierId.
    for (const call of mockPrisma.invoice.updateMany.mock.calls) {
      expect(call[0].where.tierId).toEqual({ not: null });
    }
  });
});

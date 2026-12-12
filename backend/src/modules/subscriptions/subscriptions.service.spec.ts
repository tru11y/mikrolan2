import { makeEventLogStub } from '../../common/testing/event-log.stub';
import {
  BillingPeriod,
  PaymentStatus,
  RemotePeerStatus,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import { SubscriptionsService } from './subscriptions.service';

const mockPrisma: Record<string, any> = {
  subscription: { findUnique: jest.fn(), update: jest.fn() },
  invoice: {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  tenant: {
    findUnique: jest.fn().mockResolvedValue({ name: 'TestCo' }),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  },
  notification: { create: jest.fn() },
  subscriptionTier: { findUnique: jest.fn() },
  remotePeer: { updateMany: jest.fn() },
  router: { updateMany: jest.fn() },
  auditLog: { create: jest.fn() },
  $transaction: jest.fn((fn: (tx: any) => Promise<unknown>) => fn(mockPrisma)),
};

const mockTiers = {
  getByKeyOrThrow: jest.fn().mockResolvedValue({
    id: 'tier1',
    key: 'starter',
    name: 'Starter',
    monthlyXof: 5000,
    routerLimit: 3,
  }),
  defaultUpgradeTier: jest.fn().mockResolvedValue({
    id: 'tier1',
    key: 'starter',
    name: 'Starter',
    monthlyXof: 5000,
    routerLimit: 3,
  }),
};

const mockEvents = {
  publish: jest.fn(),
  publishPlatform: jest.fn(),
};

const mockNotifications = {
  sendPushToTenant: jest.fn(),
};

function buildService() {
  return new SubscriptionsService(
    mockPrisma as any,
    mockTiers as any,
    mockEvents as any,
    mockNotifications as any,
    makeEventLogStub() as any,
  );
}

beforeEach(() => jest.clearAllMocks());

describe('SubscriptionsService', () => {
  describe('getEntitlement', () => {
    it('PRO active + not expired → tier PRO', async () => {
      const service = buildService();
      const future = new Date(Date.now() + 30 * 86_400_000);
      mockPrisma.subscription.findUnique.mockResolvedValue({
        plan: SubscriptionPlan.PRO,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: future,
        tier: { key: 'starter', routerLimit: 3 },
      });

      const e = await service.getEntitlement('t1');
      expect(e.tier).toBe('PRO');
      expect(e.remoteAllowed).toBe(true);
      expect(e.routerLimit).toBe(3);
    });

    it.each([
      ["Côte d'Ivoire", true],
      ['Sénégal', false],
      [null, false],
    ])('vente en ligne réservée à la Côte d\'Ivoire : pays %s → %s', async (country, expected) => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue({
        plan: SubscriptionPlan.PRO,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
        tier: { key: 'entreprise', onlineTicketSales: true },
        tenant: { country },
      });

      expect((await service.getEntitlement('t1')).onlineTicketSales).toBe(expected);
    });

    it('FREE plan → tier FREE, permanent local access', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue({
        plan: SubscriptionPlan.FREE,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: null,
        tier: null,
      });

      const e = await service.getEntitlement('t1');
      expect(e.tier).toBe('FREE');
      expect(e.localAllowed).toBe(true);
      expect(e.remoteAllowed).toBe(false);
    });

    it('expired PRO → falls back to FREE (local still works)', async () => {
      const service = buildService();
      const past = new Date(Date.now() - 86_400_000);
      mockPrisma.subscription.findUnique.mockResolvedValue({
        plan: SubscriptionPlan.PRO,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: past,
        tier: { key: 'essentiel', routerLimit: 3, userLimit: null },
      });

      const e = await service.getEntitlement('t1');
      expect(e.tier).toBe('FREE');
      expect(e.localAllowed).toBe(true);
      expect(e.remoteAllowed).toBe(false);
    });

    it.each(['essentiel', 'avance', 'entreprise'])(
      'tier payant %s (PRO + ACTIVE + période valide) → remoteAllowed',
      async (key) => {
        const service = buildService();
        mockPrisma.subscription.findUnique.mockResolvedValue({
          plan: SubscriptionPlan.PRO,
          status: SubscriptionStatus.ACTIVE,
          currentPeriodEnd: new Date(Date.now() + 86_400_000),
          tier: { key, routerLimit: null, userLimit: null },
        });

        const e = await service.getEntitlement('t1');
        expect(e.tier).toBe('PRO');
        expect(e.remoteAllowed).toBe(true);
        expect(e.tierKey).toBe(key);
      },
    );

    const paidSub = (tier: Record<string, unknown> | null) => ({
      plan: SubscriptionPlan.PRO,
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      tier,
    });

    it('formule avec remoteAccess=false → pas de remote même en PRO actif', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue(
        paidSub({ key: 'local', routerLimit: null, userLimit: null, remoteAccess: false, cloudBackup: false, a4Printing: false, prioritySupport: false }),
      );
      expect((await service.getEntitlement('t1')).remoteAllowed).toBe(false);
    });

    it('options de la formule reflétées dans le droit (Essentiel : aucune)', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue(
        paidSub({ key: 'essentiel', routerLimit: 3, userLimit: null, remoteAccess: true, cloudBackup: false, a4Printing: false, prioritySupport: false }),
      );
      const e = await service.getEntitlement('t1');
      expect([e.cloudBackup, e.a4Printing, e.prioritySupport]).toEqual([false, false, false]);
    });

    it('PRO hérité sans formule → remote conservé, aucune option payante', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue(paidSub(null));
      const e = await service.getEntitlement('t1');
      expect([e.remoteAllowed, e.cloudBackup, e.a4Printing, e.prioritySupport]).toEqual([true, false, false, false]);
    });

    it('FREE → aucune option payante', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue(null);
      const e = await service.getEntitlement('t1');
      expect([e.cloudBackup, e.a4Printing, e.prioritySupport]).toEqual([false, false, false]);
    });

    it('essai en cours → TRIAL avec accès distant', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue({
        plan: SubscriptionPlan.FREE,
        status: SubscriptionStatus.TRIALING,
        currentPeriodEnd: new Date(Date.now() + 5 * 86_400_000),
        tier: null,
      });

      const e = await service.getEntitlement('t1');
      expect(e.tier).toBe('TRIAL');
      expect(e.remoteAllowed).toBe(true);
      expect(e.daysLeft).toBe(5);
    });

    it('essai échu → FREE sans accès distant', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue({
        plan: SubscriptionPlan.FREE,
        status: SubscriptionStatus.TRIALING,
        currentPeriodEnd: new Date(Date.now() - 86_400_000),
        tier: null,
      });

      const e = await service.getEntitlement('t1');
      expect(e.tier).toBe('FREE');
      expect(e.remoteAllowed).toBe(false);
    });

    it.each([SubscriptionStatus.PAST_DUE, SubscriptionStatus.CANCELED])(
      'PRO avec statut %s → pas de remote',
      async (status) => {
        const service = buildService();
        mockPrisma.subscription.findUnique.mockResolvedValue({
          plan: SubscriptionPlan.PRO,
          status,
          currentPeriodEnd: new Date(Date.now() + 86_400_000),
          tier: { key: 'essentiel', routerLimit: 3, userLimit: null },
        });

        expect((await service.getEntitlement('t1')).remoteAllowed).toBe(false);
      },
    );

    it('no subscription → tier FREE', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValue(null);

      const e = await service.getEntitlement('t1');
      expect(e.tier).toBe('FREE');
      expect(e.localAllowed).toBe(true);
    });
  });

  describe('requestUpgrade', () => {
    it('creates invoice when none pending', async () => {
      const service = buildService();
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.invoice.create.mockResolvedValue({
        id: 'inv1',
        amount: 5000,
        currency: 'XOF',
        status: PaymentStatus.PENDING,
        billingPeriod: BillingPeriod.MONTHLY,
      });

      const result = await service.requestUpgrade('t1', 'u1', 'test note');
      expect(result.invoice.status).toBe(PaymentStatus.PENDING);
      expect(mockPrisma.invoice.create).toHaveBeenCalled();
      expect(mockEvents.publishPlatform).toHaveBeenCalled();
    });

    it('reuses existing PENDING invoice', async () => {
      const service = buildService();
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv-existing',
        note: 'old note',
      });
      mockPrisma.invoice.update.mockResolvedValue({
        id: 'inv-existing',
        amount: 5000,
        currency: 'XOF',
        status: PaymentStatus.PENDING,
        billingPeriod: BillingPeriod.MONTHLY,
      });

      const result = await service.requestUpgrade('t1', 'u1');
      expect(result.invoice.id).toBe('inv-existing');
      expect(mockPrisma.invoice.create).not.toHaveBeenCalled();
      expect(mockPrisma.invoice.update).toHaveBeenCalled();
    });

    describe('changement de formule', () => {
      const proOn = (tierKey: string) =>
        mockPrisma.subscription.findUnique.mockResolvedValue({
          plan: SubscriptionPlan.PRO,
          status: SubscriptionStatus.ACTIVE,
          currentPeriodEnd: new Date(Date.now() + 86_400_000),
          tier: { key: tierKey, routerLimit: null, userLimit: null },
        });

      it('refuse de descendre vers une formule moins chère (support requis)', async () => {
        const service = buildService();
        proOn('entreprise');
        mockPrisma.subscriptionTier.findUnique.mockResolvedValue({ monthlyXof: 35000 });
        mockPrisma.invoice.create.mockClear();

        await expect(service.requestUpgrade('t1', 'u1', undefined, 'starter')).rejects.toMatchObject({ status: 403 });
        expect(mockPrisma.invoice.create).not.toHaveBeenCalled();
      });

      it('autorise de monter vers une formule plus chère', async () => {
        const service = buildService();
        proOn('essentiel');
        mockPrisma.subscriptionTier.findUnique.mockResolvedValue({ monthlyXof: 1000 });
        mockPrisma.invoice.findFirst.mockResolvedValue(null);
        mockPrisma.invoice.create.mockResolvedValue({
          id: 'inv-up',
          amount: 5000,
          currency: 'XOF',
          status: PaymentStatus.PENDING,
          billingPeriod: BillingPeriod.MONTHLY,
        });

        const result = await service.requestUpgrade('t1', 'u1', undefined, 'starter');
        expect(result.invoice.id).toBe('inv-up');
      });
    });
  });

  describe('activate', () => {
    it('refuse d’activer un PRO sans formule (ni facture ni abonnement)', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValueOnce({ tenantId: 't1', currentPeriodEnd: null, tierId: null, billingPeriod: null });
      mockPrisma.invoice.findFirst.mockResolvedValue({ id: 'inv-x', tierId: null, billingPeriod: BillingPeriod.MONTHLY, periodDays: 30, tier: null });
      mockPrisma.subscription.update.mockClear();

      await expect(service.activate('t1', 'admin1', undefined, 'inv-x')).rejects.toMatchObject({ status: 400 });
      expect(mockPrisma.subscription.update).not.toHaveBeenCalled();
    });

    it('sets PRO, pays invoice, creates notification', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique
        .mockResolvedValueOnce({ tenantId: 't1', currentPeriodEnd: null, tierId: null, billingPeriod: null })
        .mockResolvedValueOnce({ plan: 'PRO', status: 'ACTIVE' }); // getForTenant
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        tierId: 'tier1',
        billingPeriod: BillingPeriod.MONTHLY,
        periodDays: 30,
        tier: { key: 'starter', name: 'Starter' },
      });
      mockPrisma.subscription.update.mockResolvedValue({});
      mockPrisma.invoice.updateMany.mockResolvedValue({});
      mockPrisma.notification.create.mockResolvedValue({});

      await service.activate('t1', 'admin1', undefined, 'inv1');

      expect(mockPrisma.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            plan: SubscriptionPlan.PRO,
            status: SubscriptionStatus.ACTIVE,
          }),
        }),
      );
      expect(mockPrisma.invoice.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: PaymentStatus.PAID }),
        }),
      );
      expect(mockPrisma.tenant.updateMany).toHaveBeenCalledWith({
        where: { id: 't1', status: { not: 'DELETED' } },
        data: { status: 'ACTIVE' },
      });
    });

    it('refuses to reactivate a DELETED tenant (409): the transaction aborts before the notification', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique.mockResolvedValueOnce({ tenantId: 't1', currentPeriodEnd: null, tierId: null, billingPeriod: null });
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1', tierId: 'tier1', billingPeriod: BillingPeriod.MONTHLY, periodDays: 30, tier: { key: 'starter', name: 'Starter' },
      });
      mockPrisma.invoice.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.tenant.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPrisma.notification.create.mockClear();

      await expect(service.activate('t1', 'admin1', undefined, 'inv1')).rejects.toMatchObject({ status: 409 });
      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    });
  });

  describe('deactivate', () => {
    it('sets FREE and revokes remote peers', async () => {
      const service = buildService();
      mockPrisma.subscription.findUnique
        .mockResolvedValueOnce({ tenantId: 't1' })
        .mockResolvedValueOnce({ plan: 'FREE', status: 'ACTIVE' });
      mockPrisma.subscription.update.mockResolvedValue({});
      mockPrisma.remotePeer.updateMany.mockResolvedValue({});
      mockPrisma.router.updateMany.mockResolvedValue({});

      await service.deactivate('t1', 'admin1');

      expect(mockPrisma.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ plan: SubscriptionPlan.FREE }),
        }),
      );
      expect(mockPrisma.remotePeer.updateMany).toHaveBeenCalledWith({
        where: { tenantId: 't1', status: RemotePeerStatus.ACTIVE },
        data: expect.objectContaining({ status: RemotePeerStatus.REVOKED }),
      });
    });
  });
});

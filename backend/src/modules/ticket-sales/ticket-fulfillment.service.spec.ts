import { GenerationType, TicketOrderStatus } from '@prisma/client';
import { getTenantContext } from '../../common/context/tenant-context';
import { MAX_FULFILL_ATTEMPTS, TicketFulfillmentService } from './ticket-fulfillment.service';

const ORDER = {
  id: 'order-1',
  tenantId: 'tenant-1',
  routerId: 'router-1',
  planId: 'plan-1',
  amountXof: 200,
  providerPaymentId: 'pr-1',
  fulfillAttempts: 0,
};
const KEYS = { apiKeyId: 'kid', apiKey: 'key', webhookSecret: 'whsec' };

function makeService() {
  const prisma = {
    ticketOrder: {
      findFirst: jest.fn().mockResolvedValue(ORDER),
      findUnique: jest.fn().mockResolvedValue(ORDER),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const merchants = {
    loadCredentials: jest.fn().mockResolvedValue({ storeId: 's1', credentials: KEYS }),
  };
  const jeko = {
    getPaymentRequest: jest
      .fn()
      .mockResolvedValue({ status: 'success', amountCents: 20_000, reference: 'order-1' }),
  };
  let seenTenant: string | undefined;
  const vouchers = {
    generate: jest.fn().mockImplementation(() => {
      seenTenant = getTenantContext()?.tenantId;
      return Promise.resolve({
        batchId: 'b1',
        pushedByServer: true,
        vouchers: [{ id: 'v1', provisioned: true }],
      });
    }),
    removeBatch: jest.fn().mockResolvedValue(undefined),
  };
  const service = new TicketFulfillmentService(
    prisma as never,
    merchants as never,
    jeko as never,
    vouchers as never,
  );
  const updates = () => prisma.ticketOrder.updateMany.mock.calls.map(([arg]) => arg);
  return { service, prisma, merchants, jeko, vouchers, updates, seenTenant: () => seenTenant };
}

describe('TicketFulfillmentService', () => {
  describe('checkPayment', () => {
    it('passe à PAID sur la seule foi du prestataire, puis livre le ticket', async () => {
      const { service, jeko, updates, vouchers } = makeService();

      await service.checkPayment(ORDER);

      expect(jeko.getPaymentRequest).toHaveBeenCalledWith(KEYS, 'pr-1');
      expect(updates()[0]).toMatchObject({
        where: {
          id: 'order-1',
          status: {
            in: [TicketOrderStatus.PENDING, TicketOrderStatus.EXPIRED, TicketOrderStatus.FAILED],
          },
        },
        data: { status: TicketOrderStatus.PAID, providerPaymentId: 'pr-1' },
      });
      expect(vouchers.generate).toHaveBeenCalledTimes(1);
    });

    it('rattrape une commande en échec que le prestataire déclare finalement payée', async () => {
      const { service, updates } = makeService();

      await service.checkPayment(ORDER);

      expect(updates()[0].where.status.in).toContain(TicketOrderStatus.FAILED);
    });

    describe("commande sans identifiant de paiement (création restée sans réponse)", () => {
      const ORPHAN = { ...ORDER, providerPaymentId: null };

      it("adopte l'identifiant de la notification quand le prestataire confirme notre commande", async () => {
        const { service, jeko, updates, vouchers } = makeService();

        await service.checkPayment(ORPHAN, 'pr-notifie');

        expect(jeko.getPaymentRequest).toHaveBeenCalledWith(KEYS, 'pr-notifie');
        expect(updates()[0].data).toMatchObject({
          status: TicketOrderStatus.PAID,
          providerPaymentId: 'pr-notifie',
        });
        expect(vouchers.generate).toHaveBeenCalledTimes(1);
      });

      it("ignore un identifiant notifié qui paie une autre commande", async () => {
        const { service, jeko, updates, vouchers } = makeService();
        jeko.getPaymentRequest.mockResolvedValue({
          status: 'success',
          amountCents: 20_000,
          reference: 'autre-commande',
        });

        await service.checkPayment(ORPHAN, 'pr-notifie');

        expect(updates().every((u) => u.data.status === undefined)).toBe(true);
        expect(vouchers.generate).not.toHaveBeenCalled();
      });

      it.each(['error', 'pending'])(
        "ne décide rien sur un identifiant notifié en état %s",
        async (status) => {
          const { service, jeko, prisma } = makeService();
          jeko.getPaymentRequest.mockResolvedValue({ status });

          await service.checkPayment(ORPHAN, 'pr-notifie');

          expect(prisma.ticketOrder.updateMany).not.toHaveBeenCalled();
        },
      );

      it("sans identifiant notifié : rien à interroger", async () => {
        const { service, jeko } = makeService();

        await service.checkPayment(ORPHAN);

        expect(jeko.getPaymentRequest).not.toHaveBeenCalled();
      });

      it("transmet l'identifiant du webhook à la vérification", async () => {
        const { service, prisma, jeko } = makeService();
        prisma.ticketOrder.findFirst.mockResolvedValue(ORPHAN);

        await service.checkPaymentByReference('tenant-1', 'order-1', 'pr-notifie');

        expect(jeko.getPaymentRequest).toHaveBeenCalledWith(KEYS, 'pr-notifie');
      });
    });

    it('ne livre rien quand la commande était déjà payée (webhook rejoué)', async () => {
      const { service, prisma, vouchers } = makeService();
      prisma.ticketOrder.updateMany.mockResolvedValue({ count: 0 });

      await service.checkPayment(ORDER);

      expect(vouchers.generate).not.toHaveBeenCalled();
    });

    it.each([
      ['le montant', { amountCents: 100, reference: 'order-1' }],
      ['la référence', { amountCents: 20_000, reference: 'autre-commande' }],
    ])('refuse un paiement dont %s ne correspond pas à la commande', async (_label, payment) => {
      const { service, jeko, prisma } = makeService();
      jeko.getPaymentRequest.mockResolvedValue({ status: 'success', ...payment });

      await service.checkPayment(ORDER);

      expect(prisma.ticketOrder.updateMany.mock.calls[0][0].data).toEqual({
        lastCheckedAt: expect.any(Date),
      });
      expect(prisma.ticketOrder.updateMany).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['error', { status: TicketOrderStatus.FAILED }],
      ['pending', {}],
    ])('paiement %s : pas de ticket', async (status, data) => {
      const { service, jeko, updates, vouchers } = makeService();
      jeko.getPaymentRequest.mockResolvedValue({ status });

      await service.checkPayment(ORDER);

      expect(updates()[0].where).toEqual({ id: 'order-1', status: TicketOrderStatus.PENDING });
      expect(updates()[0].data).toMatchObject(data);
      expect(updates()[0].data.lastCheckedAt).toBeInstanceOf(Date);
      expect(vouchers.generate).not.toHaveBeenCalled();
    });

    it("ne cherche la commande d'un webhook que dans le tenant du jeton", async () => {
      const { service, prisma, jeko } = makeService();
      prisma.ticketOrder.findFirst.mockResolvedValue(null);

      await service.checkPaymentByReference('tenant-2', 'order-1');

      expect(prisma.ticketOrder.findFirst.mock.calls[0][0].where).toEqual({
        id: 'order-1',
        tenantId: 'tenant-2',
      });
      expect(jeko.getPaymentRequest).not.toHaveBeenCalled();
    });
  });

  describe('fulfill', () => {
    it('crée un ticket AUTO dans le contexte du tenant et marque la commande livrée', async () => {
      const { service, vouchers, updates, seenTenant } = makeService();

      await expect(service.fulfill('order-1')).resolves.toBe(true);

      expect(seenTenant()).toBe('tenant-1');
      expect(vouchers.generate).toHaveBeenCalledWith(
        'router-1',
        { planId: 'plan-1', quantity: 1 },
        'ticket-order:order-1:0',
        GenerationType.AUTO,
      );
      expect(updates()[1]).toMatchObject({
        where: { id: 'order-1', status: TicketOrderStatus.PAID },
        data: { status: TicketOrderStatus.FULFILLED, voucherId: 'v1' },
      });
    });

    it('ne livre pas quand une autre exécution a déjà réservé la commande', async () => {
      const { service, prisma, vouchers } = makeService();
      prisma.ticketOrder.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.fulfill('order-1')).resolves.toBe(false);
      expect(vouchers.generate).not.toHaveBeenCalled();
    });

    it("compte un échec et change de clé à l'essai suivant quand le routeur ne répond pas", async () => {
      const { service, prisma, vouchers, updates } = makeService();
      vouchers.generate.mockResolvedValueOnce({ batchId: 'b0', pushedByServer: true, vouchers: [] });

      await expect(service.fulfill('order-1')).resolves.toBe(false);
      expect(vouchers.removeBatch).toHaveBeenCalledWith('b0');
      expect(updates()[1].data).toEqual({ fulfillAttempts: { increment: 1 } });

      prisma.ticketOrder.findUnique.mockResolvedValue({ ...ORDER, fulfillAttempts: 1 });
      await service.fulfill('order-1');
      expect(vouchers.generate.mock.calls[1][2]).toBe('ticket-order:order-1:1');
    });

    it('compte un échec quand la génération lève', async () => {
      const { service, vouchers, updates } = makeService();
      vouchers.generate.mockRejectedValue(new Error('PLAN_NOT_FOUND'));

      await expect(service.fulfill('order-1')).resolves.toBe(false);
      expect(updates()[1].data).toEqual({ fulfillAttempts: { increment: 1 } });
    });

    it("n'insiste pas quand le ticket attend un push depuis le téléphone du tenant", async () => {
      const { service, vouchers, updates } = makeService();
      vouchers.generate.mockResolvedValue({
        pushedByServer: false,
        vouchers: [{ id: 'v1', provisioned: false }],
      });

      await service.fulfill('order-1');

      expect(updates()[1].data).toEqual({ fulfillAttempts: MAX_FULFILL_ATTEMPTS });
    });

    it('ne compte pas un échec quand la génération précédente est encore en cours', async () => {
      const { service, vouchers, prisma } = makeService();
      vouchers.generate.mockResolvedValue({ __replay: 'in_progress' });

      await expect(service.fulfill('order-1')).resolves.toBe(false);
      expect(prisma.ticketOrder.updateMany).toHaveBeenCalledTimes(1);
    });

    it('abandonne après le nombre maximal de tentatives', async () => {
      const { service, prisma, vouchers } = makeService();
      prisma.ticketOrder.findUnique.mockResolvedValue({
        ...ORDER,
        fulfillAttempts: MAX_FULFILL_ATTEMPTS,
      });

      await expect(service.fulfill('order-1')).resolves.toBe(false);
      expect(prisma.ticketOrder.updateMany).not.toHaveBeenCalled();
      expect(vouchers.generate).not.toHaveBeenCalled();
    });
  });
});

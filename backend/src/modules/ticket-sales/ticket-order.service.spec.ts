import { HttpStatus } from '@nestjs/common';
import { Prisma, TicketOrderStatus } from '@prisma/client';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { TicketOrderService } from './ticket-order.service';

const PORTAL_TOKEN = 'p'.repeat(32);
const IDEM_KEY = '3f2b8c1e-9d4a-4f6b-8a2c-1e5d7f9b0c3a';
const ROUTER = {
  id: 'router-1',
  tenantId: 'tenant-1',
  mode: 'REMOTE',
  identity: 'rb951',
  alias: null,
  tenant: { name: 'Open +' },
};
const PLAN = { id: 'd1a7b2c4-5e6f-4a8b-9c0d-1e2f3a4b5c6d', priceXof: 200 };
const DTO = { planId: PLAN.id, paymentMethod: 'wave' as const };
const MERCHANT = {
  provider: 'JEKO',
  storeId: 'store-1',
  credentials: { apiKeyId: 'kid', apiKey: 'key', webhookSecret: 'whsec' },
};

interface OrderData {
  id: string;
  publicToken: string;
  planId: string;
  paymentMethod: string;
  amountXof: number;
  expiresAt: Date;
  status?: TicketOrderStatus;
  paymentUrl?: string | null;
  voucherId?: string | null;
}

function makeService(overrides: { portalBaseUrl?: string; onlineTicketSales?: boolean } = {}) {
  let stored: OrderData | null = null;
  const row = () =>
    stored && {
      tenantId: 'tenant-1',
      voucherId: stored.voucherId ?? null,
      publicToken: stored.publicToken,
      status: stored.status ?? TicketOrderStatus.PENDING,
      amountXof: stored.amountXof,
      paymentUrl: stored.paymentUrl ?? null,
      expiresAt: stored.expiresAt,
      planId: stored.planId,
      paymentMethod: stored.paymentMethod,
      plan: { name: '1 heure' },
      tenant: { name: 'Open +' },
      router: { portalToken: PORTAL_TOKEN },
    };
  const prisma = {
    router: { findFirst: jest.fn().mockResolvedValue(ROUTER) },
    routerLinkMember: {
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    },
    remotePeer: { findFirst: jest.fn().mockResolvedValue({ id: 'peer-1' }) },
    voucher: { findFirst: jest.fn().mockResolvedValue({ code: 'AB12CD', password: 'AB12CD' }) },
    plan: {
      findFirst: jest.fn().mockResolvedValue(PLAN),
      findMany: jest.fn().mockResolvedValue([]),
    },
    ticketOrder: {
      findUnique: jest.fn().mockImplementation(() => Promise.resolve(row())),
      create: jest.fn().mockImplementation(({ data }: { data: OrderData }) => {
        stored = { ...data };
        return Promise.resolve(data);
      }),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn().mockImplementation(({ data }: { data: Partial<OrderData> }) => {
        stored = { ...(stored as OrderData), ...data };
        return Promise.resolve(row());
      }),
    },
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'RADIUS_ENABLED' ? true : (overrides.portalBaseUrl ?? 'https://pay.example.test'),
    ),
  };
  const subscriptions = {
    getEntitlement: jest
      .fn()
      .mockResolvedValue({ onlineTicketSales: overrides.onlineTicketSales ?? true }),
  };
  const merchants = { loadCredentials: jest.fn().mockResolvedValue(MERCHANT) };
  const jeko = {
    createPaymentRequest: jest
      .fn()
      .mockResolvedValue({ id: 'pr-1', redirectUrl: 'https://pay.jeko.africa/pay_request/pr/pr-1' }),
  };
  const service = new TicketOrderService(
    prisma as never,
    config as never,
    subscriptions as never,
    merchants as never,
    jeko as never,
  );
  return { service, prisma, merchants, jeko, seed: (o: OrderData) => (stored = o) };
}

describe('TicketOrderService', () => {
  describe('createOrder', () => {
    it("crée la commande au prix du forfait puis le paiement sur le compte du tenant", async () => {
      const { service, prisma, jeko, merchants } = makeService();

      const view = await service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY);

      const created = prisma.ticketOrder.create.mock.calls[0][0].data;
      expect(created).toMatchObject({
        tenantId: 'tenant-1',
        routerId: 'router-1',
        planId: PLAN.id,
        amountXof: 200,
        idempotencyKey: IDEM_KEY,
      });
      expect(created.publicToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(merchants.loadCredentials).toHaveBeenCalledWith('tenant-1');
      expect(jeko.createPaymentRequest).toHaveBeenCalledWith(MERCHANT.credentials, {
        storeId: 'store-1',
        amountXof: 200,
        reference: created.id,
        paymentMethod: 'wave',
        successUrl: `https://pay.example.test/o/${created.publicToken}`,
        errorUrl: `https://pay.example.test/o/${created.publicToken}`,
        payerPhone: undefined,
      });
      expect(view).toMatchObject({
        orderToken: created.publicToken,
        status: TicketOrderStatus.PENDING,
        amountXof: 200,
        paymentUrl: 'https://pay.jeko.africa/pay_request/pr/pr-1',
      });
    });

    it('ne cherche le forfait que dans le routeur et le tenant du portail, vendable et actif', async () => {
      const { service, prisma } = makeService();

      await service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY);

      expect(prisma.plan.findFirst.mock.calls[0][0].where).toEqual({
        id: PLAN.id,
        tenantId: 'tenant-1',
        routerId: 'router-1',
        status: 'ACTIVE',
        publicSaleEnabled: true,
        deletedAt: null,
      });
    });

    it('rejoue la même commande pour une clé déjà vue, sans second paiement', async () => {
      const { service, prisma, jeko } = makeService();
      const first = await service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY);

      const second = await service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY);

      expect(second).toEqual(first);
      expect(prisma.ticketOrder.create).toHaveBeenCalledTimes(1);
      expect(jeko.createPaymentRequest).toHaveBeenCalledTimes(1);
    });

    it('refuse une clé rejouée avec un autre forfait', async () => {
      const { service } = makeService();
      await service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY);

      await expect(
        service.createOrder(PORTAL_TOKEN, { ...DTO, paymentMethod: 'orange' }, IDEM_KEY),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        errorCode: ErrorCode.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
      });
    });

    it('rend la commande gagnante quand deux requêtes simultanées partagent la clé', async () => {
      const { service, prisma, jeko, seed } = makeService();
      prisma.ticketOrder.findUnique.mockResolvedValueOnce(null);
      prisma.ticketOrder.create.mockImplementationOnce(() => {
        seed({
          id: 'winner',
          publicToken: 'w'.repeat(43),
          planId: PLAN.id,
          paymentMethod: 'wave',
          amountXof: 200,
          expiresAt: new Date(),
          paymentUrl: 'https://pay.jeko.africa/pay_request/pr/winner',
        });
        return Promise.reject(
          new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
        );
      });

      const view = await service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY);

      expect(view.orderToken).toBe('w'.repeat(43));
      expect(jeko.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('marque la commande FAILED et libère la clé quand le prestataire refuse le paiement', async () => {
      const { service, prisma, jeko } = makeService();
      jeko.createPaymentRequest.mockRejectedValue(
        new BusinessException(HttpStatus.BAD_GATEWAY, ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE, 'x', {
          refused: true,
        }),
      );

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        status: HttpStatus.BAD_GATEWAY,
      });
      const failedId = prisma.ticketOrder.create.mock.calls[0][0].data.id;
      expect(prisma.ticketOrder.update.mock.calls[0][0].data).toEqual({
        idempotencyKey: `${IDEM_KEY}:${failedId}`,
        status: TicketOrderStatus.FAILED,
      });
    });

    it('garde la commande PENDING quand la réponse du prestataire est incertaine (délai, panne)', async () => {
      const { service, prisma, jeko } = makeService();
      jeko.createPaymentRequest.mockRejectedValue(
        new BusinessException(HttpStatus.BAD_GATEWAY, ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE, 'x'),
      );

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        status: HttpStatus.BAD_GATEWAY,
      });
      expect(prisma.ticketOrder.update.mock.calls[0][0].data).not.toHaveProperty('status');
    });

    it("refuse de vendre tant qu'un routeur du lien RADIUS n'est pas provisionné", async () => {
      const { service, prisma } = makeService();
      prisma.routerLinkMember.findFirst.mockResolvedValue({ linkId: 'link-1' });
      prisma.routerLinkMember.count.mockResolvedValue(1);

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        errorCode: ErrorCode.PORTAL_UNAVAILABLE,
      });
      expect(prisma.ticketOrder.create).not.toHaveBeenCalled();
    });

    it("masque à l'acheteur un refus des clés du tenant", async () => {
      const { service, jeko } = makeService();
      jeko.createPaymentRequest.mockRejectedValue(
        new BusinessException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          ErrorCode.MERCHANT_ACCOUNT_REJECTED,
          'x',
        ),
      );

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        errorCode: ErrorCode.PORTAL_UNAVAILABLE,
      });
    });

    it.each([
      ['formule sans vente en ligne', { onlineTicketSales: false }],
      ['portail public non configuré', { portalBaseUrl: '' }],
    ])('est indisponible : %s', async (_label, overrides) => {
      const { service, prisma } = makeService(overrides);

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        errorCode: ErrorCode.PORTAL_UNAVAILABLE,
      });
      expect(prisma.ticketOrder.create).not.toHaveBeenCalled();
    });

    it('est indisponible sans compte marchand', async () => {
      const { service, prisma, merchants } = makeService();
      merchants.loadCredentials.mockRejectedValue(new Error('absent'));

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        errorCode: ErrorCode.PORTAL_UNAVAILABLE,
      });
      expect(prisma.ticketOrder.create).not.toHaveBeenCalled();
    });

    it('refuse de vendre quand le serveur ne peut pas créer le ticket sur le routeur', async () => {
      const { service, prisma, jeko } = makeService();
      prisma.remotePeer.findFirst.mockResolvedValue(null);

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        errorCode: ErrorCode.PORTAL_UNAVAILABLE,
      });
      expect(prisma.ticketOrder.create).not.toHaveBeenCalled();
      expect(jeko.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('vend sur un routeur local rattaché à un lien RADIUS actif', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue({ ...ROUTER, mode: 'LOCAL' });
      prisma.routerLinkMember.findFirst.mockResolvedValue({ linkId: 'link-1' });

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).resolves.toMatchObject({
        status: TicketOrderStatus.PENDING,
      });
    });

    it.each([
      ['inconnu', null],
      ['gratuit', { ...PLAN, priceXof: 0 }],
    ])('refuse un forfait %s', async (_label, plan) => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst.mockResolvedValue(plan);

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        status: HttpStatus.NOT_FOUND,
        errorCode: ErrorCode.PLAN_NOT_FOUND,
      });
    });

    it('plafonne les demandes de paiement poussées vers un même numéro', async () => {
      const { service, jeko, prisma } = makeService();
      // Chaque essai porte une clé neuve : aucun n'est le rejeu d'une commande existante.
      prisma.ticketOrder.findUnique.mockResolvedValue(null);
      const dto = { planId: PLAN.id, paymentMethod: 'mtn' as const, payerPhone: '+2250701020304' };
      const attempt = (n: number) =>
        service.createOrder(PORTAL_TOKEN, dto, `3f2b8c1e-9d4a-4f6b-8a2c-00000000000${n}`);

      for (const n of [1, 2, 3]) await attempt(n);
      await expect(attempt(4)).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
        errorCode: ErrorCode.TICKET_ORDER_RATE_LIMITED,
      });
      // Même numéro écrit sans le « + » : même plafond.
      await expect(
        service.createOrder(PORTAL_TOKEN, { ...dto, payerPhone: '2250701020304' }, `${IDEM_KEY}`),
      ).rejects.toMatchObject({ errorCode: ErrorCode.TICKET_ORDER_RATE_LIMITED });
      expect(jeko.createPaymentRequest).toHaveBeenCalledTimes(3);

      // Un autre numéro n'est pas touché.
      await service.createOrder(
        PORTAL_TOKEN,
        { ...dto, payerPhone: '+2250599887766' },
        '3f2b8c1e-9d4a-4f6b-8a2c-000000000009',
      );
      expect(jeko.createPaymentRequest).toHaveBeenCalledTimes(4);
    });

    it("plafonne les commandes ouvertes d'un même portail, avant tout appel au prestataire", async () => {
      const { service, prisma, jeko } = makeService();
      prisma.ticketOrder.count.mockResolvedValue(30);

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        errorCode: ErrorCode.TICKET_ORDER_RATE_LIMITED,
      });
      expect(prisma.ticketOrder.count.mock.calls[0][0].where).toMatchObject({
        routerId: 'router-1',
        status: TicketOrderStatus.PENDING,
      });
      expect(prisma.ticketOrder.create).not.toHaveBeenCalled();
      expect(jeko.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('répond 404 pour un portail fermé ou inconnu', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(null);

      await expect(service.createOrder(PORTAL_TOKEN, DTO, IDEM_KEY)).rejects.toMatchObject({
        status: HttpStatus.NOT_FOUND,
        errorCode: ErrorCode.PORTAL_NOT_FOUND,
      });
    });
  });

  describe('getOrder', () => {
    it("ne rend plus l'URL de paiement une fois la commande sortie de PENDING", async () => {
      const { service, seed } = makeService();
      seed({
        id: 'o1',
        publicToken: 't'.repeat(43),
        planId: PLAN.id,
        paymentMethod: 'wave',
        amountXof: 200,
        expiresAt: new Date(),
        status: TicketOrderStatus.PAID,
        paymentUrl: 'https://pay.jeko.africa/pay_request/pr/o1',
      });

      await expect(service.getOrder('t'.repeat(43))).resolves.toMatchObject({
        status: TicketOrderStatus.PAID,
        paymentUrl: null,
        ticket: null,
      });
    });

    it('rend le code du ticket une fois livré, cherché dans le tenant de la commande', async () => {
      const { service, prisma, seed } = makeService();
      seed({
        id: 'o1',
        publicToken: 't'.repeat(43),
        planId: PLAN.id,
        paymentMethod: 'wave',
        amountXof: 200,
        expiresAt: new Date(),
        status: TicketOrderStatus.FULFILLED,
        voucherId: 'v1',
      });

      await expect(service.getOrder('t'.repeat(43))).resolves.toMatchObject({
        status: TicketOrderStatus.FULFILLED,
        ticket: { code: 'AB12CD', password: 'AB12CD' },
      });
      expect(prisma.voucher.findFirst.mock.calls[0][0].where).toEqual({
        id: 'v1',
        tenantId: 'tenant-1',
      });
    });

    it('répond 404 pour un jeton inconnu', async () => {
      const { service } = makeService();

      await expect(service.getOrder('x'.repeat(43))).rejects.toMatchObject({
        status: HttpStatus.NOT_FOUND,
        errorCode: ErrorCode.TICKET_ORDER_NOT_FOUND,
      });
    });
  });

  describe('getPortal', () => {
    it('ne liste que les forfaits vendables du routeur du portail', async () => {
      const { service, prisma } = makeService();

      const view = await service.getPortal(PORTAL_TOKEN);

      expect(prisma.router.findFirst.mock.calls[0][0].where).toMatchObject({
        portalToken: PORTAL_TOKEN,
        deletedAt: null,
      });
      expect(prisma.plan.findMany.mock.calls[0][0].where).toEqual({
        tenantId: 'tenant-1',
        routerId: 'router-1',
        status: 'ACTIVE',
        publicSaleEnabled: true,
        deletedAt: null,
      });
      expect(view).toMatchObject({ tenantName: 'Open +', routerName: 'rb951' });
    });
  });
});

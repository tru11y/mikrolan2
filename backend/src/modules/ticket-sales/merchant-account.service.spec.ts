import { HttpStatus } from '@nestjs/common';
import { MerchantProvider } from '@prisma/client';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { MerchantAccountService } from './merchant-account.service';

const DTO = {
  provider: MerchantProvider.JEKO,
  storeId: '59ae202a-f583-4a15-970f-9e99bd1e0baa',
  apiKeyId: 'key-id-123',
  apiKey: 'api-key-secret',
  webhookSecret: 'webhook-secret',
};

const crypto = {
  encrypt: jest.fn((s: string) => `enc(${s})`),
  decrypt: jest.fn((s: string) => s.slice(4, -1)),
};

function makeService() {
  const prisma = {
    ticketOrder: { count: jest.fn().mockResolvedValue(0) },
    merchantAccount: {
      findUnique: jest.fn(),
      upsert: jest.fn().mockImplementation(({ create }) =>
        Promise.resolve({
          id: 'ma-1',
          provider: create.provider,
          storeId: create.storeId,
          webhookToken: create.webhookToken,
          updatedAt: new Date('2026-12-01T00:00:00Z'),
        }),
      ),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const subscriptions = { assertOnlineTicketSales: jest.fn().mockResolvedValue(undefined) };
  const eventLog = { success: jest.fn() };
  const jeko = { verifyStore: jest.fn().mockResolvedValue(undefined) };
  const service = new MerchantAccountService(
    prisma as never,
    crypto as never,
    subscriptions as never,
    eventLog as never,
    jeko as never,
  );
  return { service, prisma, subscriptions, eventLog, jeko };
}

describe('MerchantAccountService', () => {
  beforeEach(() => jest.clearAllMocks());

  it('refuse la configuration quand la formule ne couvre pas la vente en ligne', async () => {
    const { service, prisma, subscriptions } = makeService();
    subscriptions.assertOnlineTicketSales.mockRejectedValue(
      new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.ONLINE_TICKET_SALES_NOT_ENTITLED,
        'non',
      ),
    );

    await expect(service.upsert('t1', 'u1', DTO)).rejects.toBeInstanceOf(BusinessException);
    expect(prisma.merchantAccount.upsert).not.toHaveBeenCalled();
  });

  it('chiffre les trois secrets et ne les renvoie ni ne les journalise', async () => {
    const { service, prisma, eventLog } = makeService();

    const view = await service.upsert('t1', 'u1', DTO);

    const { create, update } = prisma.merchantAccount.upsert.mock.calls[0][0];
    expect(create.credEncrypted).toBe(
      `enc(${JSON.stringify({ apiKeyId: DTO.apiKeyId, apiKey: DTO.apiKey, webhookSecret: DTO.webhookSecret })})`,
    );
    expect(create.tenantId).toBe('t1');
    for (const leaked of [JSON.stringify(view), JSON.stringify(eventLog.success.mock.calls)]) {
      expect(leaked).not.toContain(DTO.apiKey);
      expect(leaked).not.toContain(DTO.apiKeyId);
      expect(leaked).not.toContain(DTO.webhookSecret);
    }
    expect(update).not.toHaveProperty('webhookToken');
  });

  it("expose un chemin de webhook porté par un jeton imprévisible", async () => {
    const { service, prisma } = makeService();

    const first = await service.upsert('t1', 'u1', DTO);
    const second = await service.upsert('t2', 'u2', DTO);

    const token = prisma.merchantAccount.upsert.mock.calls[0][0].create.webhookToken as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first.webhookPath).toBe(`/api/webhooks/jeko/${token}`);
    expect(second.webhookPath).not.toBe(first.webhookPath);
  });

  it('get renvoie null sans compte, et ne lit jamais les secrets', async () => {
    const { service, prisma } = makeService();
    prisma.merchantAccount.findUnique.mockResolvedValue(null);

    await expect(service.get('t1')).resolves.toBeNull();
    const { where, select } = prisma.merchantAccount.findUnique.mock.calls[0][0];
    expect(where).toEqual({ tenantId: 't1' });
    expect(select).not.toHaveProperty('credEncrypted');
  });

  it('loadCredentials déchiffre les clés du tenant demandé', async () => {
    const { service, prisma } = makeService();
    const credentials = { apiKeyId: 'a', apiKey: 'b', webhookSecret: 'c' };
    prisma.merchantAccount.findUnique.mockResolvedValue({
      provider: MerchantProvider.JEKO,
      storeId: DTO.storeId,
      credEncrypted: `enc(${JSON.stringify(credentials)})`,
    });

    await expect(service.loadCredentials('t1')).resolves.toEqual({
      provider: MerchantProvider.JEKO,
      storeId: DTO.storeId,
      credentials,
    });
    expect(prisma.merchantAccount.findUnique.mock.calls[0][0].where).toEqual({ tenantId: 't1' });
  });

  it('loadCredentials et remove signalent un compte absent', async () => {
    const { service, prisma } = makeService();
    prisma.merchantAccount.findUnique.mockResolvedValue(null);
    prisma.merchantAccount.deleteMany.mockResolvedValue({ count: 0 });

    await expect(service.loadCredentials('t1')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
    });
    await expect(service.remove('t1', 'u1')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
    });
  });

  it('refuse la suppression tant que des paiements sont en cours', async () => {
    const { service, prisma } = makeService();
    prisma.ticketOrder.count.mockResolvedValue(2);

    await expect(service.remove('t1', 'u1')).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      errorCode: ErrorCode.MERCHANT_ACCOUNT_HAS_PENDING_ORDERS,
    });
    expect(prisma.merchantAccount.deleteMany).not.toHaveBeenCalled();
    expect(prisma.ticketOrder.count.mock.calls[0][0].where).toMatchObject({ tenantId: 't1' });
  });

  it('remove ne supprime que le compte du tenant', async () => {
    const { service, prisma } = makeService();

    await service.remove('t1', 'u1');

    expect(prisma.merchantAccount.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 't1' } });
  });
});

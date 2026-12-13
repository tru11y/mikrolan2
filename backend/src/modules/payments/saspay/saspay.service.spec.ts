import { HttpStatus } from '@nestjs/common';
import {
  BillingPeriod,
  PaymentIntentStatus,
  PaymentProvider,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { BusinessException } from '../../../common/exceptions/business.exception';
import { ErrorCode } from '../../../common/error-codes';
import { SaspayService } from './saspay.service';
import type { SaspayWebhookEvent } from './dto/webhook.dto';

const CONFIG: Record<string, unknown> = {
  SASPAY_ENABLED: true,
  SASPAY_COUNTRY: 'CI',
  SASPAY_NETWORKS: ['WAVE', 'ORANGE'],
  SASPAY_CHECKOUT_SUCCESS_URL: 'https://app/success',
  SASPAY_CHECKOUT_CANCEL_URL: 'https://app/cancel',
};

const mockPrisma: Record<string, any> = {
  user: { findFirst: jest.fn() },
  invoice: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  paymentIntent: {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  webhookEventLog: { create: jest.fn() },
};

const mockConfig = {
  get: jest.fn((key: string) => CONFIG[key]),
};

const mockTiers = {
  getByKeyOrThrow: jest.fn(),
};

const mockClient = {
  createCheckoutSession: jest.fn(),
};

const mockSubscriptions = {
  activate: jest.fn(),
  assertNotDowngrade: jest.fn(),
};

function buildService() {
  return new SaspayService(
    mockPrisma as any,
    mockConfig as any,
    mockTiers as any,
    mockClient as any,
    mockSubscriptions as any,
  );
}

const TIER = { id: 'tier-1', key: 'pro', monthlyXof: 5000, annualDiscount: 0 };

function p2002(target = 'eventHash'): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('dup', {
    code: 'P2002',
    clientVersion: 'x',
    meta: { target: [target] },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.get.mockImplementation((key: string) => CONFIG[key]);
  mockSubscriptions.assertNotDowngrade.mockResolvedValue(undefined);
  mockPrisma.paymentIntent.updateMany.mockResolvedValue({ count: 0 });
});

describe('SaspayService.createCheckout', () => {
  const dto = { tierKey: 'pro', billingPeriod: BillingPeriod.MONTHLY } as any;

  it('throws SERVICE_UNAVAILABLE when SasPay disabled', async () => {
    mockConfig.get.mockImplementation((key: string) =>
      key === 'SASPAY_ENABLED' ? false : CONFIG[key],
    );
    const svc = buildService();
    await expect(svc.createCheckout('t-1', 'u-1', dto)).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      errorCode: ErrorCode.PAYMENT_PROVIDER_DISABLED,
    });
  });

  it('throws UNAUTHORIZED when user has no email', async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    const svc = buildService();
    await expect(svc.createCheckout('t-1', 'u-1', dto)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
      errorCode: ErrorCode.TENANT_CONTEXT_MISSING,
    });
  });

  it('creates invoice + intent and returns checkout url (server-side amount)', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: 'a@b.c', name: 'Al' });
    mockTiers.getByKeyOrThrow.mockResolvedValue(TIER);
    mockPrisma.invoice.findFirst.mockResolvedValue(null);
    mockPrisma.invoice.create.mockResolvedValue({ id: 'inv-1' });
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(null);
    mockPrisma.paymentIntent.create.mockResolvedValue({ id: 'pi-1' });
    mockClient.createCheckoutSession.mockResolvedValue({
      id: 'sess-1',
      checkoutUrl: 'https://pay/sess-1',
      expiresAt: new Date(),
    });
    mockPrisma.paymentIntent.update.mockResolvedValue({ id: 'pi-1' });

    const svc = buildService();
    const res = await svc.createCheckout('t-1', 'u-1', dto);

    expect(res).toMatchObject({
      intentId: 'pi-1',
      checkoutUrl: 'https://pay/sess-1',
      invoiceId: 'inv-1',
    });
    // Montant recalculé serveur = prix mensuel du tier, jamais depuis le DTO.
    expect(res.amount).toBe(5000);
    expect(mockPrisma.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amount: 5000,
          currency: 'XOF',
          provider: PaymentProvider.SASPAY,
          status: PaymentStatus.PENDING,
        }),
      }),
    );
    expect(mockClient.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5000, reference: 'MKL-inv-1' }),
    );
  });

  it('reuses an existing PENDING invoice instead of creating a new one', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: 'a@b.c', name: 'Al' });
    mockTiers.getByKeyOrThrow.mockResolvedValue(TIER);
    mockPrisma.invoice.findFirst.mockResolvedValue({ id: 'inv-old', tenantId: 't-1' });
    mockPrisma.invoice.update.mockResolvedValue({ count: 1 });
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(null);
    mockPrisma.paymentIntent.create.mockResolvedValue({ id: 'pi-2' });
    mockClient.createCheckoutSession.mockResolvedValue({
      id: 'sess-2',
      checkoutUrl: 'https://pay/sess-2',
      expiresAt: null,
    });
    mockPrisma.paymentIntent.update.mockResolvedValue({ id: 'pi-2' });

    const svc = buildService();
    const res = await svc.createCheckout('t-1', 'u-1', dto);

    expect(mockPrisma.invoice.create).not.toHaveBeenCalled();
    expect(mockPrisma.invoice.update).toHaveBeenCalled();
    expect(res.invoiceId).toBe('inv-old');
  });

  it('debounces: returns existing valid PENDING intent without recreating a session', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: 'a@b.c', name: 'Al' });
    mockTiers.getByKeyOrThrow.mockResolvedValue(TIER);
    mockPrisma.invoice.findFirst.mockResolvedValue(null);
    mockPrisma.invoice.create.mockResolvedValue({ id: 'inv-3' });
    mockPrisma.paymentIntent.findFirst.mockResolvedValue({
      id: 'pi-existing',
      checkoutUrl: 'https://pay/existing',
    });

    const svc = buildService();
    const res = await svc.createCheckout('t-1', 'u-1', dto);

    expect(res.intentId).toBe('pi-existing');
    expect(res.checkoutUrl).toBe('https://pay/existing');
    expect(mockClient.createCheckoutSession).not.toHaveBeenCalled();
    expect(mockPrisma.paymentIntent.create).not.toHaveBeenCalled();
  });

  it('ne ressert pas une session ouverte à un autre montant et annule les anciennes (regression audit-p1 checkout)', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: 'a@b.c', name: 'Al' });
    mockTiers.getByKeyOrThrow.mockResolvedValue(TIER);
    mockPrisma.invoice.findFirst.mockResolvedValue({ id: 'inv-old', tenantId: 't-1', amount: 1000 });
    mockPrisma.invoice.update.mockResolvedValue({ count: 1 });
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(null);
    mockPrisma.paymentIntent.create.mockResolvedValue({ id: 'pi-new' });
    mockClient.createCheckoutSession.mockResolvedValue({ id: 's', checkoutUrl: 'https://pay/new', expiresAt: null });
    mockPrisma.paymentIntent.update.mockResolvedValue({ id: 'pi-new' });

    const res = await buildService().createCheckout('t-1', 'u-1', dto);

    expect(mockPrisma.paymentIntent.updateMany).toHaveBeenCalledWith({
      where: {
        invoiceId: 'inv-old',
        status: PaymentIntentStatus.PENDING,
        amountRequested: { not: res.amount },
      },
      data: { status: PaymentIntentStatus.CANCELLED },
    });
    expect(mockPrisma.paymentIntent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ amountRequested: res.amount }) }),
    );
    expect(res.checkoutUrl).toBe('https://pay/new');
  });

  it('refuse un downgrade avant toute écriture (regression audit-p1 checkout)', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: 'a@b.c', name: 'Al' });
    mockTiers.getByKeyOrThrow.mockResolvedValue(TIER);
    mockSubscriptions.assertNotDowngrade.mockRejectedValue(
      new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.TIER_DOWNGRADE_NOT_ALLOWED, 'x'),
    );

    await expect(buildService().createCheckout('t-1', 'u-1', dto)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
    expect(mockPrisma.invoice.update).not.toHaveBeenCalled();
    expect(mockPrisma.invoice.create).not.toHaveBeenCalled();
  });

  it('ignore les factures comptables sans formule (regression audit-p1 checkout)', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: 'a@b.c', name: 'Al' });
    mockTiers.getByKeyOrThrow.mockResolvedValue(TIER);
    mockPrisma.invoice.findFirst.mockResolvedValue(null);
    mockPrisma.invoice.create.mockResolvedValue({ id: 'inv-n' });
    mockPrisma.paymentIntent.findFirst.mockResolvedValue({ id: 'pi', checkoutUrl: 'https://pay/x' });

    await buildService().createCheckout('t-1', 'u-1', dto);

    expect(mockPrisma.invoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 't-1', status: PaymentStatus.PENDING, tierId: { not: null } },
      }),
    );
  });

  it('marks the intent FAILED and rethrows when the SasPay client errors', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: 'a@b.c', name: 'Al' });
    mockTiers.getByKeyOrThrow.mockResolvedValue(TIER);
    mockPrisma.invoice.findFirst.mockResolvedValue(null);
    mockPrisma.invoice.create.mockResolvedValue({ id: 'inv-4' });
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(null);
    mockPrisma.paymentIntent.create.mockResolvedValue({ id: 'pi-4' });
    const boom = new BusinessException(
      HttpStatus.BAD_GATEWAY,
      ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
      'down',
    );
    mockClient.createCheckoutSession.mockRejectedValue(boom);
    mockPrisma.paymentIntent.update.mockResolvedValue({ id: 'pi-4' });

    const svc = buildService();
    await expect(svc.createCheckout('t-1', 'u-1', dto)).rejects.toBe(boom);
    expect(mockPrisma.paymentIntent.update).toHaveBeenCalledWith({
      where: { id: 'pi-4' },
      data: { status: PaymentIntentStatus.FAILED },
    });
  });
});

describe('SaspayService.getIntentStatus', () => {
  it('returns the intent when found', async () => {
    mockPrisma.paymentIntent.findFirst.mockResolvedValue({ id: 'pi-1', status: 'PENDING' });
    const svc = buildService();
    await expect(svc.getIntentStatus('t-1', 'pi-1')).resolves.toMatchObject({ id: 'pi-1' });
  });

  it('throws NOT_FOUND when the intent does not belong to the tenant', async () => {
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(null);
    const svc = buildService();
    await expect(svc.getIntentStatus('t-1', 'pi-x')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      errorCode: ErrorCode.PAYMENT_INTENT_NOT_FOUND,
    });
  });
});

describe('SaspayService.handleWebhookEvent', () => {
  const INTENT = {
    id: 'pi-1',
    tenantId: 't-1',
    invoiceId: 'inv-1',
    amountRequested: 5000,
    currency: 'XOF',
  };

  function successEvent(overrides: Record<string, unknown> = {}): SaspayWebhookEvent {
    return {
      event: 'transaction.success',
      data: {
        id: 'sess-1',
        reference: 'MKL-inv-1',
        currency: 'XOF',
        charged: 5000,
        net_amount: 4900,
        fee: 100,
        metadata: { intentId: 'pi-1' },
        ...overrides,
      },
    } as SaspayWebhookEvent;
  }

  it('is idempotent on duplicate delivery (eventHash P2002 → acked, no work)', async () => {
    mockPrisma.webhookEventLog.create.mockRejectedValue(p2002('eventHash'));
    const svc = buildService();
    const res = await svc.handleWebhookEvent(successEvent(), 'hash-1');
    expect(res).toEqual({ handled: true, reason: 'duplicate_delivery' });
    expect(mockPrisma.paymentIntent.findFirst).not.toHaveBeenCalled();
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('acks non-transaction events without parsing', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    const svc = buildService();
    const res = await svc.handleWebhookEvent(
      { event: 'settlement.created', data: {} } as SaspayWebhookEvent,
      'hash-2',
    );
    expect(res).toEqual({ handled: true, reason: 'non_transaction_event' });
  });

  it('acks with invalid_payload when transaction data fails schema', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    const svc = buildService();
    const res = await svc.handleWebhookEvent(
      { event: 'transaction.success', data: { id: '' } } as SaspayWebhookEvent,
      'hash-3',
    );
    expect(res).toEqual({ handled: true, reason: 'invalid_payload' });
  });

  it('acks intent_not_found when no PaymentIntent matches', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(null);
    const svc = buildService();
    const res = await svc.handleWebhookEvent(successEvent(), 'hash-4');
    expect(res).toEqual({ handled: true, reason: 'intent_not_found' });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    mockPrisma.invoice.findFirst.mockResolvedValue({ amount: 5000 });
  });

  it('fail-closed si la facture a changé de prix depuis l’ouverture de la session (regression audit-p1 checkout)', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    mockPrisma.invoice.findFirst.mockResolvedValue({ amount: 120000 });

    const res = await buildService().handleWebhookEvent(successEvent(), 'hash-stale');

    expect(res).toEqual({ handled: true, reason: 'amount_mismatch' });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
    expect(mockPrisma.paymentIntent.update).not.toHaveBeenCalled();
  });

  it('activates atomically on transaction.success (pin reference → activate → activatedAt)', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    mockPrisma.paymentIntent.update.mockResolvedValue({});
    mockSubscriptions.activate.mockResolvedValue(undefined);

    const svc = buildService();
    const res = await svc.handleWebhookEvent(successEvent(), 'hash-5');

    expect(res).toEqual({ handled: true, reason: 'activated' });
    expect(mockPrisma.paymentIntent.update).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: 'pi-1' },
        data: expect.objectContaining({
          providerReference: 'MKL-inv-1',
          status: PaymentIntentStatus.SUCCESS,
          amountCharged: 5000,
        }),
      }),
    );
    expect(mockSubscriptions.activate).toHaveBeenCalledWith(
      't-1',
      'saspay-webhook',
      undefined,
      'inv-1',
    );
    expect(mockPrisma.paymentIntent.update).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: 'pi-1' },
        data: expect.objectContaining({ activatedAt: expect.any(Date) }),
      }),
    );
  });

  it('rejects success without reference (missing_reference, no activation)', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    const svc = buildService();
    const res = await svc.handleWebhookEvent(
      successEvent({ reference: undefined }),
      'hash-6',
    );
    expect(res).toEqual({ handled: true, reason: 'missing_reference' });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('fail-closed on undercharge (amount_mismatch, no activation)', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    const svc = buildService();
    const res = await svc.handleWebhookEvent(successEvent({ charged: 4999 }), 'hash-7');
    expect(res).toEqual({ handled: true, reason: 'amount_mismatch' });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('fail-closed on wrong currency (amount_mismatch, no activation)', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    const svc = buildService();
    const res = await svc.handleWebhookEvent(successEvent({ currency: 'USD' }), 'hash-8');
    expect(res).toEqual({ handled: true, reason: 'amount_mismatch' });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('fail-closed on missing amount (amount_mismatch, no activation)', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    const svc = buildService();
    const res = await svc.handleWebhookEvent(successEvent({ charged: undefined }), 'hash-9');
    expect(res).toEqual({ handled: true, reason: 'amount_mismatch' });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('dedup at transaction level: concurrent success on same reference (P2002 → already_processed)', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    mockPrisma.paymentIntent.update.mockRejectedValueOnce(p2002('providerReference'));
    const svc = buildService();
    const res = await svc.handleWebhookEvent(successEvent(), 'hash-10');
    expect(res).toEqual({ handled: true, reason: 'already_processed' });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('maps transaction.failed → FAILED only while PENDING', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    mockPrisma.paymentIntent.updateMany.mockResolvedValue({ count: 1 });
    const svc = buildService();
    const res = await svc.handleWebhookEvent(
      { event: 'transaction.failed', data: { reference: 'MKL-inv-1' } } as SaspayWebhookEvent,
      'hash-11',
    );
    expect(res).toEqual({ handled: true, reason: PaymentIntentStatus.FAILED });
    expect(mockPrisma.paymentIntent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pi-1', status: PaymentIntentStatus.PENDING },
        data: expect.objectContaining({ status: PaymentIntentStatus.FAILED }),
      }),
    );
  });

  it('maps transaction.cancelled → CANCELLED', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    mockPrisma.paymentIntent.updateMany.mockResolvedValue({ count: 1 });
    const svc = buildService();
    const res = await svc.handleWebhookEvent(
      { event: 'transaction.cancelled', data: { reference: 'MKL-inv-1' } } as SaspayWebhookEvent,
      'hash-12',
    );
    expect(res).toEqual({ handled: true, reason: PaymentIntentStatus.CANCELLED });
  });

  it('notes other transaction.* events by storing the last raw event', async () => {
    mockPrisma.webhookEventLog.create.mockResolvedValue({});
    mockPrisma.paymentIntent.findFirst.mockResolvedValue(INTENT);
    mockPrisma.paymentIntent.update.mockResolvedValue({});
    const svc = buildService();
    const res = await svc.handleWebhookEvent(
      { event: 'transaction.created', data: { reference: 'MKL-inv-1' } } as SaspayWebhookEvent,
      'hash-13',
    );
    expect(res).toEqual({ handled: true, reason: 'noted' });
    expect(mockPrisma.paymentIntent.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pi-1' } }),
    );
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('rethrows unexpected webhookEventLog errors (non-P2002)', async () => {
    const other = new Error('db down');
    mockPrisma.webhookEventLog.create.mockRejectedValue(other);
    const svc = buildService();
    await expect(svc.handleWebhookEvent(successEvent(), 'hash-14')).rejects.toBe(other);
  });
});

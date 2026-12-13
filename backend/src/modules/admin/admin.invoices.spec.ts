import { makeEventLogStub } from '../../common/testing/event-log.stub';
import {
  AuditAction,
  BillingPeriod,
} from '@prisma/client';
import { AdminService } from './admin.service';

const mockPrisma: Record<string, any> = {
  invoice: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findMany: jest.fn().mockResolvedValue([]) },
  subscription: { update: jest.fn() },
  tenant: { update: jest.fn() },
  notification: { create: jest.fn().mockResolvedValue({ id: 'notif-1' }) },
  auditLog: { create: jest.fn() },
  $transaction: jest.fn((arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: typeof mockPrisma) => Promise<unknown>)(mockPrisma) : Promise.all(arg as unknown[]),
  ),
};

const mockNotifications = { sendPushToTenant: jest.fn().mockResolvedValue(undefined) };
const mockSubscriptions = {
  activate: jest.fn().mockResolvedValue({ plan: 'PRO', status: 'ACTIVE' }),
};

const actor = { userId: 'admin-1', tenantId: 'platform' };

const mockEventLog = makeEventLogStub();

function buildService() {
  return new AdminService(mockPrisma as any, mockNotifications as any, mockSubscriptions as any, { get: jest.fn(), set: jest.fn(), del: jest.fn() } as any, {} as any, {} as any, {} as any, mockEventLog as any, {} as any);
}

beforeEach(() => jest.clearAllMocks());

describe('AdminService.validateInvoice', () => {
  it('délègue à SubscriptionsService.activate et active le tenant', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      tenantId: 'tenant-1',
      status: 'PENDING',
      periodDays: 30,
      tierId: 'tier-1',
      billingPeriod: BillingPeriod.MONTHLY,
    });

    const service = buildService();
    const result = await service.validateInvoice('inv-1', actor, {});

    expect(result).toEqual({ validated: true });
    expect(mockSubscriptions.activate).toHaveBeenCalledWith(
      'tenant-1',
      'admin-1',
      30,
      'inv-1',
    );
    // tenant.status = ACTIVE is now handled atomically inside activate()
  });

  it('utilise le periodDays du DTO quand fourni', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      tenantId: 'tenant-1',
      status: 'PENDING',
      periodDays: 30,
    });

    const service = buildService();
    await service.validateInvoice('inv-1', actor, { periodDays: 90 });

    expect(mockSubscriptions.activate).toHaveBeenCalledWith(
      'tenant-1',
      'admin-1',
      90,
      'inv-1',
    );
  });

  it('convertit months en periodDays', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      tenantId: 'tenant-1',
      status: 'PENDING',
      periodDays: 30,
    });

    const service = buildService();
    await service.validateInvoice('inv-1', actor, { months: 3 });

    expect(mockSubscriptions.activate).toHaveBeenCalledWith(
      'tenant-1',
      'admin-1',
      90,
      'inv-1',
    );
  });

  it('rejette une facture introuvable avec NotFoundException', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue(null);
    const service = buildService();

    await expect(service.validateInvoice('missing', actor, {})).rejects.toMatchObject({ status: 404 });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });

  it('rejette une facture déjà traitée (non PENDING) avec BadRequestException', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      tenantId: 'tenant-1',
      status: 'PAID',
      periodDays: 30,
    });
    const service = buildService();

    await expect(service.validateInvoice('inv-1', actor, {})).rejects.toMatchObject({ status: 400 });
    expect(mockSubscriptions.activate).not.toHaveBeenCalled();
  });
});

describe('AdminService.rejectInvoice', () => {
  it('marque la facture FAILED, notifie le motif et journalise', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      tenantId: 'tenant-1',
      status: 'PENDING',
    });

    const service = buildService();
    const result = await service.rejectInvoice('inv-1', actor, {
      reason: 'Preuve illisible',
    });

    expect(result).toEqual({ rejected: true });
    expect(mockPrisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: 'inv-1', status: 'PENDING' },
      data: { status: 'FAILED' },
    });
    expect(mockPrisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 'tenant-1',
          type: 'PAYMENT_REJECTED',
          body: 'Preuve illisible',
        }),
      }),
    );
    expect(mockEventLog.success).toHaveBeenCalledWith(
      AuditAction.REJECT,
      'Invoice',
      'inv-1',
      { reason: 'Preuve illisible' },
      expect.objectContaining({ tenantId: 'tenant-1' }),
    );
    expect(mockNotifications.sendPushToTenant).toHaveBeenCalledWith(
      'tenant-1',
      'Paiement refusé',
      'Preuve illisible',
      null,
      expect.objectContaining({ type: 'PAYMENT_REJECTED' }),
    );
    expect(mockPrisma.subscription.update).not.toHaveBeenCalled();
  });

  it('rejette une facture introuvable avec NotFoundException', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue(null);
    const service = buildService();

    await expect(
      service.rejectInvoice('missing', actor, { reason: 'x' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejette une facture déjà traitée (non PENDING) avec BadRequestException', async () => {
    mockPrisma.invoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      tenantId: 'tenant-1',
      status: 'FAILED',
    });
    const service = buildService();

    await expect(
      service.rejectInvoice('inv-1', actor, { reason: 'x' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('AdminService.listInvoices — filtre de statut (regression audit-p3 invoices)', () => {
  it('sans statut (« Tous les statuts ») : aucune contrainte de statut', async () => {
    mockPrisma.invoice.findMany.mockResolvedValue([]);
    await buildService().listInvoices({ limit: 50 } as never);
    expect(mockPrisma.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} }),
    );
  });

  it('avec statut : filtre sur ce statut', async () => {
    mockPrisma.invoice.findMany.mockResolvedValue([]);
    await buildService().listInvoices({ status: 'PAID', limit: 50 } as never);
    expect(mockPrisma.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'PAID' } }),
    );
  });
});

import { ManagementMode, VoucherStatus } from '@prisma/client';
import { ErrorCode } from '../../common/error-codes';
import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { VoucherService } from './voucher.service';

jest.mock('../../common/context/tenant-context', () => ({
  getTenantContext: jest.fn(() => ({ tenantId: 'tenant-1', userId: 'user-1', role: 'ADMIN' })),
}));

interface Row {
  id: string;
  status: VoucherStatus;
}

/**
 * Base réduite aux tickets et aux commandes en ligne : `sold` liste les
 * tickets qu'une commande payée a livrés.
 */
function build(rows: Row[], sold: string[]) {
  let vouchers = rows.map((r) => ({
    ...r,
    batchId: 'batch-1',
    mikrotikId: null,
    routerId: 'router-1',
    router: { mode: ManagementMode.LOCAL },
    sessions: [],
  }));
  const inIds = (where: { id?: string | { in: string[] } }) => (v: Row) =>
    typeof where.id === 'string' ? v.id === where.id : (where.id?.in.includes(v.id) ?? true);
  const voucher = {
    findFirst: jest.fn(async ({ where }: { where: { id: string } }) => vouchers.find(inIds(where)) ?? null),
    findMany: jest.fn(async ({ where }: { where: { id?: { in: string[] }; status?: VoucherStatus } }) =>
      vouchers.filter((v) => inIds(where)(v) && (!where.status || v.status === where.status)),
    ),
    updateMany: jest.fn(async ({ where }: { where: { id: string | { in: string[] } } }) => {
      const hit = vouchers.filter((v) => inIds(where)(v) && v.status !== VoucherStatus.ACTIVE);
      for (const v of hit) v.status = VoucherStatus.REVOKED;
      return { count: hit.length };
    }),
    deleteMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
      vouchers = vouchers.filter((v) => !where.id.in.includes(v.id));
    }),
    delete: jest.fn(async ({ where }: { where: { id: string } }) => {
      vouchers = vouchers.filter((v) => v.id !== where.id);
    }),
    count: jest.fn(async () => vouchers.length),
  };
  const prisma: Record<string, unknown> = {
    voucher,
    session: { deleteMany: jest.fn() },
    voucherBatch: { findFirst: jest.fn().mockResolvedValue({ id: 'batch-1' }), delete: jest.fn() },
    ticketOrder: {
      findMany: jest.fn(async ({ where }: { where: { voucherId: { in: string[] } } }) =>
        sold.filter((id) => where.voucherId.in.includes(id)).map((voucherId) => ({ voucherId })),
      ),
    },
    $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(prisma)),
  };
  const service = new VoucherService(
    prisma as never,
    { run: jest.fn() } as never,
    makeEventLogStub() as never,
    { get: () => false } as never,
  );
  return { service, remaining: () => vouchers.map((v) => v.id) };
}

describe('tickets vendus en ligne', () => {
  it('« Nettoyer les tickets » garde un ticket payé que son acheteur n\'a pas encore utilisé', async () => {
    const { service, remaining } = build(
      [
        { id: 'stock', status: VoucherStatus.GENERATED },
        { id: 'vendu', status: VoucherStatus.GENERATED },
      ],
      ['vendu'],
    );

    const result = await service.removeAllEligible('router-1');

    expect(remaining()).toEqual(['vendu']);
    expect(result).toMatchObject({ analyzed: 2, deleted: 1, protectedActive: 1 });
  });

  it('la suppression d\'un lot épargne aussi le ticket vendu', async () => {
    const { service, remaining } = build([{ id: 'vendu', status: VoucherStatus.GENERATED }], ['vendu']);

    await service.removeBatch('batch-1');

    expect(remaining()).toEqual(['vendu']);
  });

  it('refuse la suppression directe du ticket vendu non utilisé', async () => {
    const { service, remaining } = build([{ id: 'vendu', status: VoucherStatus.GENERATED }], ['vendu']);

    await expect(service.remove('vendu')).rejects.toMatchObject({
      errorCode: ErrorCode.VOUCHER_ACTIVE_PROTECTED,
    });
    expect(remaining()).toEqual(['vendu']);
  });

  it("laisse supprimer un ticket vendu que l'opérateur a révoqué, et un ticket de stock", async () => {
    const { service, remaining } = build(
      [
        { id: 'revoque', status: VoucherStatus.REVOKED },
        { id: 'stock', status: VoucherStatus.GENERATED },
      ],
      ['revoque'],
    );

    await service.remove('revoque');
    await service.remove('stock');

    expect(remaining()).toEqual([]);
  });
});

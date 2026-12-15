import { UserRole } from '@prisma/client';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import type { TenantContext } from '../../common/context/tenant-context';
import type { PrismaService } from '../../prisma/prisma.service';
import type { EventLogService } from '../events/event-log.service';
import { VendorCashService } from './vendor-cash.service';

// docs/CAISSE_RAPPROCHEMENT.md — orchestration : confiage, reprise, remise.

const OWNER: TenantContext = { tenantId: 'T-1', userId: 'U-OWNER', role: UserRole.OWNER };

interface FakeDb {
  voucherBatch: { findFirst: jest.Mock };
  user: { findFirst: jest.Mock; findMany: jest.Mock };
  voucher: {
    findMany: jest.Mock;
    updateMany: jest.Mock;
    count: jest.Mock;
    groupBy: jest.Mock;
  };
  vendorTicketHandout: {
    create: jest.Mock;
    update: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
  };
  cashRemittance: {
    create: jest.Mock;
    update: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
  };
  $transaction: jest.Mock;
}

function makeDb(): FakeDb {
  const db: FakeDb = {
    voucherBatch: { findFirst: jest.fn() },
    user: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    voucher: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    vendorTicketHandout: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    cashRemittance: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(),
  };
  // Transaction interactive : on exécute la closure avec le même faux client,
  // donc une exception levée dedans remonte telle quelle (= rollback).
  db.$transaction.mockImplementation(
    (fn: (tx: FakeDb) => Promise<unknown>): Promise<unknown> => fn(db),
  );
  return db;
}

function makeService(db: FakeDb): VendorCashService {
  const eventLog = {
    success: jest.fn().mockResolvedValue(undefined),
  } as unknown as EventLogService;
  return new VendorCashService(db as unknown as PrismaService, eventLog);
}

function errorCodeOf(err: unknown): string {
  expect(err).toBeInstanceOf(BusinessException);
  return (err as BusinessException).errorCode;
}

const VENDOR_ON_R1 = {
  id: 'V-1',
  name: 'Koffi N.',
  email: 'koffi@example.test',
  verifierAssignment: { routerId: 'R-1' },
};

function unassignedStack(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `v-${i + 1}`,
    seq: i + 1,
    code: `CODE-${String(i + 1).padStart(3, '0')}`,
  }));
}

describe('VendorCashService.handOut', () => {
  it('confie les N premiers tickets et restitue les codes de début et de fin', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue({ id: 'B-1', routerId: 'R-1' });
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    db.voucher.findMany.mockResolvedValue(unassignedStack(200));
    db.vendorTicketHandout.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: 'H-1', ...data }),
    );
    db.voucher.updateMany.mockResolvedValue({ count: 50 });

    const result = await makeService(db).handOut(OWNER, 'B-1', { vendorId: 'V-1', quantity: 50 });

    expect(result.quantity).toBe(50);
    expect(result.codeFrom).toBe('CODE-001');
    expect(result.codeTo).toBe('CODE-050');
    expect(result.seqFrom).toBe(1);
    expect(result.seqTo).toBe(50);
    // L'ordre de lecture EST l'ordre de la pile : sans ce tri, la plage ment.
    const readArgs = db.voucher.findMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      orderBy: unknown;
    };
    expect(readArgs.where).toMatchObject({ batchId: 'B-1', handoutId: null });
    expect(readArgs.orderBy).toEqual([{ seq: 'asc' }, { code: 'asc' }]);
  });

  it('ne prend que des tickets encore non confiés', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue({ id: 'B-1', routerId: 'R-1' });
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    db.voucher.findMany.mockResolvedValue(unassignedStack(10));
    db.vendorTicketHandout.create.mockResolvedValue({
      id: 'H-1',
      vendorId: 'V-1',
      quantity: 10,
      seqFrom: 1,
      seqTo: 10,
      codeFrom: 'CODE-001',
      codeTo: 'CODE-010',
    });
    db.voucher.updateMany.mockResolvedValue({ count: 10 });

    await makeService(db).handOut(OWNER, 'B-1', { vendorId: 'V-1' });

    const claim = db.voucher.updateMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(claim.where).toMatchObject({ handoutId: null });
  });

  it('annule tout si un autre confiage a pris les mêmes tickets entre-temps', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue({ id: 'B-1', routerId: 'R-1' });
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    db.voucher.findMany.mockResolvedValue(unassignedStack(50));
    db.vendorTicketHandout.create.mockResolvedValue({ id: 'H-1', quantity: 50 });
    // Deux tickets ont été confiés ailleurs entre la lecture et l'écriture.
    db.voucher.updateMany.mockResolvedValue({ count: 48 });

    await expect(
      makeService(db).handOut(OWNER, 'B-1', { vendorId: 'V-1', quantity: 50 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_NOT_ENOUGH_UNASSIGNED });
  });

  it('refuse un vendeur qui n\'est pas affecté au routeur du lot', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue({ id: 'B-1', routerId: 'R-1' });
    db.user.findFirst.mockResolvedValue({
      ...VENDOR_ON_R1,
      verifierAssignment: { routerId: 'R-2' },
    });

    try {
      await makeService(db).handOut(OWNER, 'B-1', { vendorId: 'V-1', quantity: 5 });
      fail('aurait dû refuser');
    } catch (err) {
      expect(errorCodeOf(err)).toBe(ErrorCode.CASH_VENDOR_ROUTER_MISMATCH);
    }
    expect(db.vendorTicketHandout.create).not.toHaveBeenCalled();
  });

  it('refuse un vendeur sans aucune affectation de routeur', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue({ id: 'B-1', routerId: 'R-1' });
    db.user.findFirst.mockResolvedValue({ ...VENDOR_ON_R1, verifierAssignment: null });

    await expect(
      makeService(db).handOut(OWNER, 'B-1', { vendorId: 'V-1' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_VENDOR_ROUTER_MISMATCH });
  });

  it('refuse un lot inconnu', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue(null);
    await expect(
      makeService(db).handOut(OWNER, 'B-404', { vendorId: 'V-1' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_BATCH_NOT_FOUND });
  });

  it('refuse de découper un lot imprimé avant la migration', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue({ id: 'B-OLD', routerId: 'R-1' });
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    db.voucher.findMany.mockResolvedValue(
      Array.from({ length: 200 }, (_, i) => ({ id: `o-${i}`, seq: null, code: `OLD-${i}` })),
    );

    await expect(
      makeService(db).handOut(OWNER, 'B-OLD', { vendorId: 'V-1', quantity: 50 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_BATCH_NOT_SPLITTABLE });
    expect(db.vendorTicketHandout.create).not.toHaveBeenCalled();
  });

  it('accepte le confiage global d\'un lot imprimé avant la migration', async () => {
    const db = makeDb();
    db.voucherBatch.findFirst.mockResolvedValue({ id: 'B-OLD', routerId: 'R-1' });
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    db.voucher.findMany.mockResolvedValue(
      Array.from({ length: 3 }, (_, i) => ({ id: `o-${i}`, seq: null, code: `OLD-${i}` })),
    );
    db.vendorTicketHandout.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: 'H-OLD', ...data }),
    );
    db.voucher.updateMany.mockResolvedValue({ count: 3 });

    const result = await makeService(db).handOut(OWNER, 'B-OLD', { vendorId: 'V-1' });
    expect(result.quantity).toBe(3);
    expect(result.seqFrom).toBeNull();
    expect(result.codeFrom).toBe('OLD-0');
  });
});

describe('VendorCashService.returnUnsold', () => {
  it('ne libère que les tickets non consommés', async () => {
    const db = makeDb();
    db.vendorTicketHandout.findFirst.mockResolvedValue({
      id: 'H-1',
      batchId: 'B-1',
      vendorId: 'V-1',
      quantity: 50,
      returnedAt: null,
    });
    db.voucher.updateMany.mockResolvedValue({ count: 4 });
    db.vendorTicketHandout.update.mockResolvedValue({ id: 'H-1' });

    const result = await makeService(db).returnUnsold(OWNER, 'H-1');

    expect(result).toEqual({ id: 'H-1', released: 4, keptBecauseUsed: 46 });
    const where = (db.voucher.updateMany.mock.calls[0][0] as { where: Record<string, unknown> })
      .where;
    // Un ticket consommé n'est JAMAIS réattribuable : c'est cette règle qui
    // rend une imputation datée inutile.
    expect(where).toMatchObject({ handoutId: 'H-1', usedAt: null });
  });

  it('refuse une reprise déjà effectuée', async () => {
    const db = makeDb();
    db.vendorTicketHandout.findFirst.mockResolvedValue({
      id: 'H-1',
      batchId: 'B-1',
      vendorId: 'V-1',
      quantity: 10,
      returnedAt: new Date('2026-12-10T00:00:00.000Z'),
    });

    await expect(makeService(db).returnUnsold(OWNER, 'H-1')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_HANDOUT_ALREADY_RETURNED,
    });
  });

  it('refuse un confiage inconnu', async () => {
    const db = makeDb();
    db.vendorTicketHandout.findFirst.mockResolvedValue(null);
    await expect(makeService(db).returnUnsold(OWNER, 'H-404')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_HANDOUT_NOT_FOUND,
    });
  });
});

describe('VendorCashService.recordRemittance', () => {
  it('fige l\'attendu dans la remise et clôt la période', async () => {
    const db = makeDb();
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    const handedAt = new Date('2026-12-02T08:00:00.000Z');
    db.vendorTicketHandout.findFirst.mockResolvedValue({ handedAt, routerId: 'R-1' });
    db.vendorTicketHandout.findMany.mockResolvedValue([{ id: 'H-1' }]);
    db.voucher.findMany.mockResolvedValue([
      {
        status: 'USED',
        usedAt: new Date('2026-12-05T09:00:00.000Z'),
        priceXofAtActivation: 500,
        priceSnapshotSource: 'EXACT',
        plan: { priceXof: 500 },
      },
      {
        status: 'ACTIVE',
        usedAt: new Date('2026-12-06T09:00:00.000Z'),
        priceXofAtActivation: 1000,
        priceSnapshotSource: 'EXACT',
        plan: { priceXof: 1000 },
      },
    ]);
    db.cashRemittance.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: 'CR-1', ...data }),
    );

    const result = await makeService(db).recordRemittance(OWNER, 'V-1', { amountXof: 1200 });

    const written = (db.cashRemittance.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    }).data;
    expect(written.expectedXof).toBe(1500);
    expect(written.ticketCount).toBe(2);
    expect(written.periodStart).toEqual(handedAt);
    expect(written.recordedById).toBe('U-OWNER');
    expect(result.gapXof).toBe(300);
  });

  it('exige un motif implicitement via l\'ajustement enregistré', async () => {
    const db = makeDb();
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    db.vendorTicketHandout.findFirst.mockResolvedValue({
      handedAt: new Date('2026-12-02T08:00:00.000Z'),
      routerId: 'R-1',
    });
    db.vendorTicketHandout.findMany.mockResolvedValue([{ id: 'H-1' }]);
    db.cashRemittance.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: 'CR-2', ...data }),
    );

    const result = await makeService(db).recordRemittance(OWNER, 'V-1', {
      amountXof: 0,
      adjustmentXof: -2000,
      adjustmentNote: '2 tickets offerts (promo)',
    });

    expect(result.adjustmentXof).toBe(-2000);
    expect(result.gapXof).toBe(-2000);
  });

  it('refuse une remise quand aucun ticket n\'a jamais été confié', async () => {
    const db = makeDb();
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    db.vendorTicketHandout.findFirst.mockResolvedValue(null);

    await expect(
      makeService(db).recordRemittance(OWNER, 'V-1', { amountXof: 1000 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_NO_OPEN_PERIOD });
    expect(db.cashRemittance.create).not.toHaveBeenCalled();
  });

  it('refuse un vendeur inconnu', async () => {
    const db = makeDb();
    db.user.findFirst.mockResolvedValue(null);
    await expect(
      makeService(db).recordRemittance(OWNER, 'V-404', { amountXof: 1 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_VENDOR_NOT_FOUND });
  });

  it('ouvre la nouvelle période à la fin de la précédente, sans trou ni recouvrement', async () => {
    const db = makeDb();
    db.user.findFirst.mockResolvedValue(VENDOR_ON_R1);
    const previousEnd = new Date('2026-12-12T18:00:00.000Z');
    db.vendorTicketHandout.findFirst.mockResolvedValue({
      handedAt: new Date('2026-11-14T08:00:00.000Z'),
      routerId: 'R-1',
    });
    db.vendorTicketHandout.findMany.mockResolvedValue([{ id: 'H-1' }]);
    db.cashRemittance.findFirst.mockResolvedValue({ periodEnd: previousEnd });
    db.cashRemittance.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: 'CR-3', ...data }),
    );

    await makeService(db).recordRemittance(OWNER, 'V-1', { amountXof: 500 });

    const written = (db.cashRemittance.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    }).data;
    expect(written.periodStart).toEqual(previousEnd);
  });
});

describe('VendorCashService.cancelRemittance', () => {
  it('bascule la remise en annulée sans jamais la supprimer', async () => {
    const db = makeDb();
    db.cashRemittance.findFirst.mockResolvedValue({
      id: 'CR-1',
      status: 'RECORDED',
      vendorId: 'V-1',
    });
    db.cashRemittance.update.mockResolvedValue({ id: 'CR-1', status: 'CANCELLED' });

    const result = await makeService(db).cancelRemittance(OWNER, 'CR-1');

    expect(result).toEqual({ id: 'CR-1', status: 'CANCELLED' });
    const args = db.cashRemittance.update.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(args.data).toEqual({ status: 'CANCELLED' });
  });

  it('refuse une remise déjà annulée', async () => {
    const db = makeDb();
    db.cashRemittance.findFirst.mockResolvedValue({
      id: 'CR-1',
      status: 'CANCELLED',
      vendorId: 'V-1',
    });
    await expect(makeService(db).cancelRemittance(OWNER, 'CR-1')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_REMITTANCE_ALREADY_CANCELLED,
    });
  });

  it('refuse un administrateur : réservé au propriétaire', async () => {
    const db = makeDb();
    const admin: TenantContext = { tenantId: 'T-1', userId: 'U-ADM', role: UserRole.ADMIN };
    await expect(makeService(db).cancelRemittance(admin, 'CR-1')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE,
    });
    expect(db.cashRemittance.findFirst).not.toHaveBeenCalled();
  });
});

describe('VendorCashService.summary — la carte « non confiés »', () => {
  it('ne lit rien et rend zéro tant qu\'aucun ticket n\'a jamais été confié', async () => {
    const db = makeDb();
    db.user.findMany.mockResolvedValue([]);
    db.vendorTicketHandout.findFirst.mockResolvedValue(null);

    const result = await makeService(db).summary(OWNER);

    expect(result.unassigned).toEqual({ ticketCount: 0, valueXof: 0 });
    // Sans borne, cette lecture chargerait tous les vouchers consommés du tenant.
    expect(db.voucher.findMany).not.toHaveBeenCalled();
  });

  it('borne la lecture au premier confiage, pas « depuis toujours »', async () => {
    const db = makeDb();
    const firstHandoutAt = new Date('2026-11-14T08:00:00.000Z');
    db.user.findMany.mockResolvedValue([]);
    db.vendorTicketHandout.findFirst.mockResolvedValue({ handedAt: firstHandoutAt });
    db.voucher.findMany.mockResolvedValue([
      {
        status: 'USED',
        usedAt: new Date('2026-12-01T09:00:00.000Z'),
        priceXofAtActivation: 500,
        priceSnapshotSource: 'EXACT',
        plan: { priceXof: 500 },
      },
    ]);

    const result = await makeService(db).summary(OWNER);

    expect(result.unassigned).toEqual({ ticketCount: 1, valueXof: 500 });
    const where = (db.voucher.findMany.mock.calls[0][0] as { where: Record<string, unknown> })
      .where;
    expect(where).toMatchObject({ handoutId: null });
    expect(where.usedAt).toMatchObject({ gt: firstHandoutAt });
  });
});

describe('VendorCashService — refus des rôles interdits sur chaque entrée', () => {
  const forbiddenRoles = [UserRole.MEMBER, UserRole.TICKET_VERIFIER, UserRole.SUPER_ADMIN];

  it.each(forbiddenRoles)('refuse %s avant toute lecture en base', async (role) => {
    const db = makeDb();
    const svc = makeService(db);
    const ctx: TenantContext = { tenantId: 'T-1', userId: 'U-X', role };

    await expect(svc.summary(ctx)).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE,
    });
    await expect(svc.vendorDetail(ctx, 'V-1')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE,
    });
    await expect(svc.batchDistribution(ctx, 'B-1')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE,
    });
    await expect(svc.handOut(ctx, 'B-1', { vendorId: 'V-1' })).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE,
    });
    await expect(svc.returnUnsold(ctx, 'H-1')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE,
    });
    await expect(
      svc.fixRange(ctx, 'H-1', { codeFrom: 'A', codeTo: 'B' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE });
    await expect(
      svc.recordRemittance(ctx, 'V-1', { amountXof: 1 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE });
    await expect(svc.cancelRemittance(ctx, 'CR-1')).rejects.toMatchObject({
      errorCode: ErrorCode.CASH_FORBIDDEN_FOR_ROLE,
    });

    // Aucun de ces refus ne doit avoir touché la base.
    expect(db.user.findFirst).not.toHaveBeenCalled();
    expect(db.voucherBatch.findFirst).not.toHaveBeenCalled();
    expect(db.cashRemittance.findFirst).not.toHaveBeenCalled();
    expect(db.vendorTicketHandout.findFirst).not.toHaveBeenCalled();
  });
});

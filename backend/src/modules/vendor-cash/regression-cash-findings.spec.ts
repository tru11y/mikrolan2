import { recordRemittanceSchema } from './dto/vendor-cash.schemas';
import { ENTITY_CATEGORY } from '../events/event-log.service';

/**
 * Non-régression des défauts trouvés en revue de la PR #360.
 */
describe('rapprochement de caisse — défauts corrigés', () => {
  describe("clé d'idempotence sur la remise", () => {
    it('accepte une saisie portant une clé', () => {
      const parsed = recordRemittanceSchema.safeParse({
        amountXof: 42000,
        clientRequestId: '3f0d8b1e-2c4a-4f6b-9a1d-7e5c0b2a8d44',
      });
      expect(parsed.success).toBe(true);
    });

    it('reste compatible avec un client qui n’en envoie pas', () => {
      expect(recordRemittanceSchema.safeParse({ amountXof: 42000 }).success).toBe(true);
    });

    it('refuse une clé qui n’est pas un UUID', () => {
      const parsed = recordRemittanceSchema.safeParse({
        amountXof: 42000,
        clientRequestId: 'retente-3',
      });
      expect(parsed.success).toBe(false);
    });
  });

  describe('traçabilité dans le centre d’audit', () => {
    it("classe le confiage de tickets, sinon la trace est introuvable", () => {
      expect(ENTITY_CATEGORY.VendorTicketHandout).toBe('TICKETS');
    });

    it("classe la remise de caisse, sinon la trace de l'argent est introuvable", () => {
      expect(ENTITY_CATEGORY.CashRemittance).toBe('PAYMENTS');
    });
  });
});

/**
 * `summary` lit désormais en lot. Ce test garde la propriété qui compte :
 * un écran ouvert en routine ne doit pas lancer une rafale de requêtes
 * proportionnelle au nombre de vendeurs.
 */
describe('synthèse de caisse — lecture en lot', () => {
  it('ne fait pas dépendre le nombre de requêtes du nombre de vendeurs', async () => {
    const { VendorCashService } = await import('./vendor-cash.service');
    const { UserRole, UserStatus } = await import('@prisma/client');

    const vendors = Array.from({ length: 12 }, (_, i) => ({
      id: `V-${i}`,
      name: `Vendeur ${i}`,
      email: `v${i}@example.com`,
      status: UserStatus.ACTIVE,
      verifierAssignment: { routerId: 'R-1' },
    }));

    const calls = { handoutFindMany: 0, remittanceFindMany: 0, voucherFindMany: 0, groupBy: 0 };
    const db = {
      user: { findMany: jest.fn().mockResolvedValue(vendors) },
      vendorTicketHandout: {
        findMany: jest.fn(async () => {
          calls.handoutFindMany += 1;
          return [];
        }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      cashRemittance: {
        findMany: jest.fn(async () => {
          calls.remittanceFindMany += 1;
          return [];
        }),
      },
      voucher: {
        findMany: jest.fn(async () => {
          calls.voucherFindMany += 1;
          return [];
        }),
        groupBy: jest.fn(async () => {
          calls.groupBy += 1;
          return [];
        }),
      },
    };
    const eventLog = { success: jest.fn(), failure: jest.fn() };
    const service = new VendorCashService(
      db as never,
      eventLog as never,
    );

    const result = await service.summary({
      tenantId: 'T-1',
      userId: 'U-1',
      role: UserRole.OWNER,
    });

    expect(result.vendors).toHaveLength(12);
    // Une lecture des confiages pour la synthèse, une pour le stock non confié.
    expect(calls.handoutFindMany).toBeLessThanOrEqual(2);
    expect(calls.remittanceFindMany).toBe(1);
    expect(calls.groupBy).toBeLessThanOrEqual(1);
  });
});

/**
 * Seconde revue : quatre défauts dont deux introduits par les correctifs
 * précédents. Ces cas gardent les décisions prises.
 */
describe('rapprochement de caisse — seconde revue', () => {
  it("refuse de confier des tickets à un vendeur archivé", async () => {
    const { VendorCashService } = await import('./vendor-cash.service');
    const { UserRole, UserStatus } = await import('@prisma/client');
    const { BusinessException } = await import('../../common/exceptions/business.exception');
    const { ErrorCode } = await import('../../common/error-codes');

    const db = {
      voucherBatch: {
        findFirst: jest.fn().mockResolvedValue({ id: 'B-1', routerId: 'R-1', quantity: 40 }),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'V-1',
          name: 'Koffi',
          email: 'k@example.com',
          status: UserStatus.DELETED,
          verifierAssignment: { routerId: 'R-1' },
        }),
      },
    };
    const service = new VendorCashService(db as never, { success: jest.fn() } as never);

    await expect(
      service.handOut({ tenantId: 'T-1', userId: 'U-1', role: UserRole.OWNER }, 'B-1', {
        vendorId: 'V-1',
        quantity: 10,
      } as never),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CASH_VENDOR_ARCHIVED });
    expect(BusinessException).toBeDefined();
  });

  it("laisse un vendeur archivé solder sa caisse : sa dette reste recouvrable", async () => {
    const { VendorCashService } = await import('./vendor-cash.service');
    const { UserStatus } = await import('@prisma/client');

    const db = {
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'V-1',
          name: 'Koffi',
          email: 'k@example.com',
          status: UserStatus.DELETED,
          verifierAssignment: { routerId: 'R-1' },
        }),
      },
    };
    const service = new VendorCashService(db as never, { success: jest.fn() } as never);
    // loadVendor sans `forHandout` ne doit pas lever : c'est le chemin de
    // `vendorDetail` et de `recordRemittance`.
    await expect(
      (service as never as { loadVendor(id: string): Promise<unknown> }).loadVendor('V-1'),
    ).resolves.toBeDefined();
  });
});

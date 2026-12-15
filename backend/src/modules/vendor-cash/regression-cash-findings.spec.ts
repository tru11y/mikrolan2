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

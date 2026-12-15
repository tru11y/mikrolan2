import { VoucherStatus } from '@prisma/client';
import {
  computeCumulativeGap,
  computeExpected,
  computeGap,
  isCountableSale,
  type CountableTicket,
  type Period,
} from './vendor-cash.gap';

// docs/CAISSE_RAPPROCHEMENT.md §3 — le calcul de l'écart, statut par statut.

const PERIOD: Period = {
  start: new Date('2026-12-01T00:00:00.000Z'),
  end: new Date('2026-12-15T00:00:00.000Z'),
};

function ticket(over: Partial<CountableTicket> = {}): CountableTicket {
  return {
    status: VoucherStatus.USED,
    usedAt: new Date('2026-12-05T10:00:00.000Z'),
    priceXofAtActivation: 500,
    priceSnapshotSource: 'EXACT',
    currentPlanPriceXof: 500,
    ...over,
  };
}

describe('isCountableSale — quels tickets prouvent une vente', () => {
  it('compte un ticket USED activé dans la période', () => {
    expect(isCountableSale(ticket(), PERIOD)).toBe(true);
  });

  it('compte un ticket ACTIVE : activé = sorti de la liasse, en cours ou non', () => {
    expect(isCountableSale(ticket({ status: VoucherStatus.ACTIVE }), PERIOD)).toBe(true);
  });

  it('compte un ticket EXPIRED qui a bien été activé', () => {
    expect(isCountableSale(ticket({ status: VoucherStatus.EXPIRED }), PERIOD)).toBe(true);
  });

  it('ne compte pas un EXPIRED jamais activé', () => {
    expect(
      isCountableSale(ticket({ status: VoucherStatus.EXPIRED, usedAt: null }), PERIOD),
    ).toBe(false);
  });

  it('ne compte pas un ticket GENERATED encore en liasse', () => {
    expect(
      isCountableSale(ticket({ status: VoucherStatus.GENERATED, usedAt: null }), PERIOD),
    ).toBe(false);
  });

  it('ne compte pas un GENERATED porteur d\'un usedAt (incohérence de données)', () => {
    expect(isCountableSale(ticket({ status: VoucherStatus.GENERATED }), PERIOD)).toBe(false);
  });

  it('ne compte jamais un ticket REVOKED, même activé', () => {
    expect(isCountableSale(ticket({ status: VoucherStatus.REVOKED }), PERIOD)).toBe(false);
  });

  describe('bornes de période ]start, end]', () => {
    it('exclut une consommation exactement sur la borne de début', () => {
      expect(isCountableSale(ticket({ usedAt: PERIOD.start }), PERIOD)).toBe(false);
    });

    it('inclut une consommation exactement sur la borne de fin', () => {
      expect(isCountableSale(ticket({ usedAt: PERIOD.end }), PERIOD)).toBe(true);
    });

    it('exclut une consommation après la fin', () => {
      expect(
        isCountableSale(ticket({ usedAt: new Date('2026-12-15T00:00:00.001Z') }), PERIOD),
      ).toBe(false);
    });

    it('exclut une consommation avant le début', () => {
      expect(
        isCountableSale(ticket({ usedAt: new Date('2026-11-30T23:59:59.999Z') }), PERIOD),
      ).toBe(false);
    });
  });
});

describe('computeExpected — valeur attendue', () => {
  it('somme les prix figés des tickets consommés', () => {
    const result = computeExpected(
      [ticket({ priceXofAtActivation: 500 }), ticket({ priceXofAtActivation: 1000 })],
      PERIOD,
    );
    expect(result).toEqual({
      expectedXof: 1500,
      ticketCount: 2,
      estimatedCount: 0,
      unknownCount: 0,
    });
  });

  it('ignore les tickets hors période et non vendus', () => {
    const result = computeExpected(
      [
        ticket(),
        ticket({ status: VoucherStatus.GENERATED, usedAt: null }),
        ticket({ usedAt: new Date('2026-10-01T00:00:00.000Z') }),
        ticket({ status: VoucherStatus.REVOKED }),
      ],
      PERIOD,
    );
    expect(result.ticketCount).toBe(1);
    expect(result.expectedXof).toBe(500);
  });

  it('reconstruit au prix courant du forfait et le signale comme approché', () => {
    const result = computeExpected(
      [
        ticket({
          priceXofAtActivation: null,
          priceSnapshotSource: 'ESTIMATED_FROM_CURRENT_PLAN_PRICE',
          currentPlanPriceXof: 700,
        }),
      ],
      PERIOD,
    );
    expect(result).toEqual({
      expectedXof: 700,
      ticketCount: 1,
      estimatedCount: 1,
      unknownCount: 0,
    });
  });

  it('exclut de l\'attendu un ticket dont la valeur est inconnue, et le compte à part', () => {
    const result = computeExpected(
      [
        ticket({
          priceXofAtActivation: null,
          priceSnapshotSource: 'UNKNOWN',
          currentPlanPriceXof: undefined,
        }),
        ticket({ priceXofAtActivation: 500 }),
      ],
      PERIOD,
    );
    expect(result.expectedXof).toBe(500);
    expect(result.ticketCount).toBe(1);
    expect(result.unknownCount).toBe(1);
  });

  it('ne requalifie jamais un snapshot EXACT corrompu en prix approché', () => {
    const result = computeExpected(
      [ticket({ priceXofAtActivation: 0, priceSnapshotSource: 'EXACT', currentPlanPriceXof: 900 })],
      PERIOD,
    );
    expect(result.expectedXof).toBe(0);
    expect(result.ticketCount).toBe(0);
    expect(result.unknownCount).toBe(1);
  });

  it('rend zéro sur une liste vide', () => {
    expect(computeExpected([], PERIOD)).toEqual({
      expectedXof: 0,
      ticketCount: 0,
      estimatedCount: 0,
      unknownCount: 0,
    });
  });
});

describe('computeGap — l\'écart', () => {
  it('est positif quand il manque de l\'argent', () => {
    expect(computeGap({ expectedXof: 68500, adjustmentXof: 0, amountXof: 54000 })).toBe(14500);
  });

  it('est négatif quand le vendeur a remis plus que la valeur consommée', () => {
    expect(computeGap({ expectedXof: 31000, adjustmentXof: 0, amountXof: 33000 })).toBe(-2000);
  });

  it('est annulé par un ajustement exactement compensatoire', () => {
    expect(computeGap({ expectedXof: 10000, adjustmentXof: -2000, amountXof: 8000 })).toBe(0);
  });

  it('vaut zéro quand le montant remis égale l\'attendu', () => {
    expect(computeGap({ expectedXof: 61000, adjustmentXof: 0, amountXof: 61000 })).toBe(0);
  });
});

describe('computeCumulativeGap — le seul chiffre qui converge', () => {
  it('additionne les écarts des périodes closes et celui de la période ouverte', () => {
    const closed = [
      { expectedXof: 58000, adjustmentXof: -2000, amountXof: 54000 }, // +2000
      { expectedXof: 61000, adjustmentXof: 0, amountXof: 61000 }, // 0
    ];
    expect(computeCumulativeGap(closed, 12500)).toBe(14500);
  });

  it('se réduit à l\'écart de la période ouverte quand rien n\'est clos', () => {
    expect(computeCumulativeGap([], 68500)).toBe(68500);
  });

  it('vaut zéro quand rien n\'a été confié ni remis', () => {
    expect(computeCumulativeGap([], 0)).toBe(0);
  });

  it('reste cohérent avec la somme des écarts individuels (clôture séquentielle)', () => {
    const closed = [
      { expectedXof: 1000, adjustmentXof: 0, amountXof: 400 },
      { expectedXof: 2000, adjustmentXof: 0, amountXof: 2500 },
    ];
    const individually = closed.reduce((sum, p) => sum + computeGap(p), 0);
    expect(computeCumulativeGap(closed, 300)).toBe(individually + 300);
  });
});

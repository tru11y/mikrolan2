import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { isSplittable, resolvePick, type PickCandidate } from './vendor-cash.pick';

// docs/CAISSE_RAPPROCHEMENT.md §2.3 — la prise au sommet de la pile.

/** Tickets non confiés, déjà triés par seq croissant comme le fait la base. */
function stack(count: number, startSeq = 1): PickCandidate[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `v-${startSeq + i}`,
    seq: startSeq + i,
    code: `CODE-${String(startSeq + i).padStart(3, '0')}`,
  }));
}

function legacyStack(count: number): PickCandidate[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `legacy-${i}`,
    seq: null,
    code: `OLD-${i}`,
  }));
}

function codeOf(err: unknown): string {
  expect(err).toBeInstanceOf(BusinessException);
  return (err as BusinessException).errorCode;
}

describe('isSplittable — un lot n\'est découpable que si son ordre est connu', () => {
  it('accepte un lot dont tous les tickets portent un seq', () => {
    expect(isSplittable(stack(5))).toBe(true);
  });

  it('refuse un lot imprimé avant la migration (seq nul)', () => {
    expect(isSplittable(legacyStack(5))).toBe(false);
  });

  it('refuse un lot partiellement renseigné plutôt que de deviner', () => {
    expect(isSplittable([...stack(2), ...legacyStack(1)])).toBe(false);
  });

  it('refuse un lot vide', () => {
    expect(isSplittable([])).toBe(false);
  });
});

describe('resolvePick — prend le dessus de la pile', () => {
  it('prend les N premiers seq et restitue les codes de début et de fin', () => {
    const pick = resolvePick(stack(200), 50);
    expect(pick.quantity).toBe(50);
    expect(pick.seqFrom).toBe(1);
    expect(pick.seqTo).toBe(50);
    expect(pick.codeFrom).toBe('CODE-001');
    expect(pick.codeTo).toBe('CODE-050');
    expect(pick.voucherIds).toHaveLength(50);
    expect(pick.voucherIds[0]).toBe('v-1');
    expect(pick.voucherIds[49]).toBe('v-50');
  });

  it('reprend au sommet du reste après un premier confiage', () => {
    const pick = resolvePick(stack(150, 51), 30);
    expect(pick.seqFrom).toBe(51);
    expect(pick.seqTo).toBe(80);
  });

  it('prend tout le reste quand aucune quantité n\'est demandée', () => {
    const pick = resolvePick(stack(120), null);
    expect(pick.quantity).toBe(120);
    expect(pick.seqFrom).toBe(1);
    expect(pick.seqTo).toBe(120);
  });

  it('accepte un seul ticket', () => {
    const pick = resolvePick(stack(10), 1);
    expect(pick.quantity).toBe(1);
    expect(pick.seqFrom).toBe(1);
    expect(pick.seqTo).toBe(1);
  });

  it('refuse plus de tickets qu\'il n\'en reste, en disant combien il en reste', () => {
    try {
      resolvePick(stack(30), 50);
      fail('aurait dû refuser');
    } catch (err) {
      expect(codeOf(err)).toBe(ErrorCode.CASH_NOT_ENOUGH_UNASSIGNED);
      expect((err as BusinessException).context).toEqual({ available: 30 });
    }
  });

  it('refuse quand le lot est entièrement confié', () => {
    try {
      resolvePick([], 1);
      fail('aurait dû refuser');
    } catch (err) {
      expect(codeOf(err)).toBe(ErrorCode.CASH_NOT_ENOUGH_UNASSIGNED);
    }
  });

  describe('lot sans seq (imprimé avant la migration, ou importé)', () => {
    it('refuse tout découpage plutôt que d\'inventer un ordre', () => {
      try {
        resolvePick(legacyStack(200), 50);
        fail('aurait dû refuser');
      } catch (err) {
        expect(codeOf(err)).toBe(ErrorCode.CASH_BATCH_NOT_SPLITTABLE);
        expect((err as BusinessException).context).toEqual({ available: 200 });
      }
    });

    it('autorise le confiage global, seule opération honnête sur un tel lot', () => {
      const pick = resolvePick(legacyStack(200), null);
      expect(pick.quantity).toBe(200);
      expect(pick.seqFrom).toBeNull();
      expect(pick.seqTo).toBeNull();
    });

    it('autorise le confiage global demandé par une quantité exacte', () => {
      const pick = resolvePick(legacyStack(200), 200);
      expect(pick.quantity).toBe(200);
      expect(pick.seqFrom).toBeNull();
    });
  });
});

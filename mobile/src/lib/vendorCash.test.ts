import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  adjustmentNoteError,
  cashErrorKey,
  gapHintKey,
  gapTone,
  parseAdjustment,
  parseAmount,
  parseQuantity,
  periodDays,
  rangeLabelKeys,
} from './vendorCash.ts';

describe('gapTone — on affiche un écart, on n\'accuse personne', () => {
  it('met un écart positif en ambre, jamais en rouge', () => {
    assert.equal(gapTone(14500), 'warning');
  });

  it('reste neutre quand il n\'y a pas d\'écart', () => {
    assert.equal(gapTone(0), 'muted');
  });

  it('reste neutre sur un écart négatif', () => {
    assert.equal(gapTone(-2000), 'muted');
  });
});

describe('gapHintKey', () => {
  it('explique un écart négatif par les tickets non encore utilisés', () => {
    assert.equal(gapHintKey(-2000), 'cash.gapNegativeHint');
  });

  it('n\'ajoute rien sur un écart positif ou nul', () => {
    assert.equal(gapHintKey(5000), null);
    assert.equal(gapHintKey(0), null);
  });
});

describe('parseAmount', () => {
  it('accepte un entier en francs', () => {
    assert.deepEqual(parseAmount('54000'), { ok: true, value: 54000 });
  });

  it('accepte les espaces de milliers saisis par l\'utilisateur', () => {
    assert.deepEqual(parseAmount('54 000'), { ok: true, value: 54000 });
  });

  it('accepte zéro', () => {
    assert.deepEqual(parseAmount('0'), { ok: true, value: 0 });
  });

  it('refuse une saisie vide', () => {
    assert.deepEqual(parseAmount(''), { ok: false, errorKey: 'cash.errAmountInvalid' });
  });

  it('refuse les décimales', () => {
    assert.deepEqual(parseAmount('500,5'), { ok: false, errorKey: 'cash.errAmountInvalid' });
  });

  it('refuse un montant négatif', () => {
    assert.deepEqual(parseAmount('-500'), { ok: false, errorKey: 'cash.errAmountInvalid' });
  });

  it('refuse un montant hors limite', () => {
    assert.deepEqual(parseAmount('9999999999'), {
      ok: false,
      errorKey: 'cash.errAmountTooLarge',
    });
  });
});

describe('parseAdjustment', () => {
  it('accepte un ajustement négatif (ticket offert)', () => {
    assert.deepEqual(parseAdjustment('-2000'), { ok: true, value: -2000 });
  });

  it('accepte le signe moins typographique', () => {
    assert.deepEqual(parseAdjustment('−2000'), { ok: true, value: -2000 });
  });

  it('traite une saisie vide comme aucun ajustement', () => {
    assert.deepEqual(parseAdjustment(''), { ok: true, value: 0 });
    assert.deepEqual(parseAdjustment('-'), { ok: true, value: 0 });
  });

  it('refuse autre chose qu\'un entier signé', () => {
    assert.deepEqual(parseAdjustment('2 000 F'), {
      ok: false,
      errorKey: 'cash.errAmountInvalid',
    });
  });
});

describe('adjustmentNoteError — un ajustement sans motif n\'est pas traçable', () => {
  it('exige un motif dès que l\'ajustement n\'est pas nul', () => {
    assert.equal(adjustmentNoteError(-2000, '   '), 'cash.errNoteRequired');
  });

  it('accepte un motif renseigné', () => {
    assert.equal(adjustmentNoteError(-2000, '2 tickets offerts'), null);
  });

  it('n\'exige rien sans ajustement', () => {
    assert.equal(adjustmentNoteError(0, ''), null);
  });
});

describe('parseQuantity — la prise au sommet de la pile', () => {
  it('traite une saisie vide comme « tout le reste »', () => {
    assert.deepEqual(parseQuantity('', 120, true), { ok: true, value: null });
  });

  it('accepte une quantité inférieure au reste sur un lot découpable', () => {
    assert.deepEqual(parseQuantity('50', 120, true), { ok: true, value: 50 });
  });

  it('accepte exactement tout le reste', () => {
    assert.deepEqual(parseQuantity('120', 120, true), { ok: true, value: 120 });
  });

  it('refuse plus de tickets qu\'il n\'en reste, en disant combien il en reste', () => {
    assert.deepEqual(parseQuantity('150', 120, true), {
      ok: false,
      errorKey: 'cash.errQuantityTooLarge',
      count: 120,
    });
  });

  it('refuse zéro et les valeurs non numériques', () => {
    assert.deepEqual(parseQuantity('0', 120, true), {
      ok: false,
      errorKey: 'cash.errQuantityInvalid',
    });
    assert.deepEqual(parseQuantity('abc', 120, true), {
      ok: false,
      errorKey: 'cash.errQuantityInvalid',
    });
  });

  it('refuse de découper un lot dont l\'ordre des tickets est inconnu', () => {
    assert.deepEqual(parseQuantity('50', 200, false), {
      ok: false,
      errorKey: 'cash.errLegacyBatchSplit',
    });
  });

  it('autorise le confiage global d\'un lot non découpable', () => {
    assert.deepEqual(parseQuantity('200', 200, false), { ok: true, value: 200 });
    assert.deepEqual(parseQuantity('', 200, false), { ok: true, value: null });
  });
});

describe('periodDays', () => {
  it('compte les jours entamés depuis le début de la période', () => {
    const now = new Date('2026-12-15T09:00:00.000Z');
    assert.equal(periodDays('2026-12-02T08:00:00.000Z', now), 14);
  });

  it('rend 0 sans période ouverte', () => {
    assert.equal(periodDays(null, new Date()), 0);
  });

  it('rend 0 sur une date invalide plutôt que NaN', () => {
    assert.equal(periodDays('pas-une-date', new Date()), 0);
  });

  it('rend 0 si la période commence dans le futur', () => {
    const now = new Date('2026-12-15T09:00:00.000Z');
    assert.equal(periodDays('2026-12-16T09:00:00.000Z', now), 0);
  });
});

describe('rangeLabelKeys — la vérification de la liasse', () => {
  it('affiche le numéro de rang quand le lot est ordonné', () => {
    assert.deepEqual(rangeLabelKeys(1, 50), {
      fromKey: 'cash.handoutFromCode',
      toKey: 'cash.handoutToCode',
    });
  });

  it('omet le rang sur un lot imprimé avant la mise à jour', () => {
    assert.deepEqual(rangeLabelKeys(null, null), {
      fromKey: 'cash.handoutFromCodeNoSeq',
      toKey: 'cash.handoutToCodeNoSeq',
    });
  });
});

describe('cashErrorKey', () => {
  it('traduit les refus métier du backend', () => {
    assert.equal(cashErrorKey('CASH_VENDOR_ROUTER_MISMATCH'), 'cash.errVendorNotOnRouter');
    assert.equal(cashErrorKey('CASH_BATCH_NOT_SPLITTABLE'), 'cash.errLegacyBatchSplit');
    assert.equal(cashErrorKey('CASH_NO_OPEN_PERIOD'), 'cash.errNoOpenPeriod');
    assert.equal(cashErrorKey('CASH_RANGE_OVERLAPS'), 'cash.errRangeOverlap');
  });

  it('retombe sur un message d\'enregistrement générique', () => {
    assert.equal(cashErrorKey('UNEXPECTED'), 'cash.errSave');
    assert.equal(cashErrorKey(null), 'cash.errSave');
  });
});

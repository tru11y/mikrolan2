// node --test --experimental-strip-types src/lib/paymentStatus.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billingPeriodKey, formatPaymentAmount, paymentOutcome, type PaymentIntentStatus } from './paymentStatus.ts';

test('en attente : aucun verdict', () => {
  assert.equal(paymentOutcome('PENDING'), null);
});

test('chaque issue garde son libellé et sa teinte', () => {
  assert.deepEqual(paymentOutcome('SUCCESS'), {
    titleKey: 'saspay.success',
    detailKey: 'saspay.successDetail',
    tone: 'success',
    icon: 'checkmark-circle',
  });
  assert.equal(paymentOutcome('CANCELLED')?.titleKey, 'saspay.cancelled');
  assert.equal(paymentOutcome('EXPIRED')?.titleKey, 'saspay.expired');
  assert.equal(paymentOutcome('FAILED')?.titleKey, 'saspay.failed');
});

test('toute issue non aboutie est en danger, avec le même détail', () => {
  for (const s of ['FAILED', 'CANCELLED', 'EXPIRED'] as PaymentIntentStatus[]) {
    const out = paymentOutcome(s);
    assert.equal(out?.tone, 'danger');
    assert.equal(out?.detailKey, 'saspay.failedDetail');
    assert.equal(out?.icon, 'close-circle');
  }
});

test('périodicité facturée', () => {
  assert.equal(billingPeriodKey('ANNUAL'), 'saspay.periodAnnual');
  assert.equal(billingPeriodKey('MONTHLY'), 'saspay.periodMonthly');
});

test('montant : séparateurs selon la langue, devise du serveur', () => {
  // Le séparateur de milliers français dépend de la version d'ICU (espace fine
  // ou insécable) : on vérifie les chiffres et la devise, pas l'octet d'espace.
  assert.match(formatPaymentAmount(15000, null, 'fr') ?? '', /^15\s000 FCFA$/u);
  // Le serveur facture en XOF ; l'écran doit afficher le nom usuel localement.
  assert.equal(formatPaymentAmount(15000, 'XOF', 'en'), '15,000 FCFA');
  assert.equal(formatPaymentAmount(15000, 'EUR', 'en'), '15,000 EUR');
});

test('montant inconnu : rien à afficher', () => {
  assert.equal(formatPaymentAmount(null, 'XOF', 'fr'), null);
});

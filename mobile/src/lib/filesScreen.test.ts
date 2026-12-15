// node --test --experimental-strip-types src/lib/filesScreen.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BatchRow } from './batchList.ts';
import { batchStateInfo, buildDeletionMessage, canDistribute, monthLabel } from './filesScreen.ts';

const t = (key: string, opts?: Record<string, unknown>) =>
  opts
    ? `${key}(${Object.entries(opts)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(',')})`
    : key;

function row(over: Partial<BatchRow> = {}): BatchRow {
  return {
    id: 'b1',
    routerId: 'r1',
    planName: 'Journée',
    available: 10,
    titleCount: 10,
    sellable: 4,
    archived: false,
    requested: 10,
    seq: 3,
    createdAt: '2026-12-01T10:00:00.000Z',
    state: 'completed',
    ...over,
  };
}

test('un lot épuisé est muet, quoi qu’il reste par ailleurs', () => {
  const info = batchStateInfo(row({ archived: true, sellable: 5 }), t);
  assert.equal(info.tone, 'muted');
  assert.match(info.text, /lotSoldOut/);
});

test('le nombre encore vendable passe avant « prêt »', () => {
  const info = batchStateInfo(row({ sellable: 4 }), t);
  assert.equal(info.tone, 'success');
  assert.equal(info.text, 'rapport.lotSellable(count=4)');
});

test('sans information de vente, un lot complet est simplement prêt', () => {
  assert.equal(batchStateInfo(row({ sellable: null }), t).text, 'rapport.lotReady');
});

test('un lot partiel sans compteur de vente annonce le manque', () => {
  const info = batchStateInfo(row({ state: 'partial', sellable: null, available: 7 }), t);
  assert.equal(info.tone, 'warning');
  assert.equal(info.text, 'rapport.lotPartial(available=7,requested=10)');
});

test('création en cours et échec ont leurs teintes propres', () => {
  assert.equal(batchStateInfo(row({ state: 'generating', sellable: null }), t).tone, 'primary');
  assert.equal(batchStateInfo(row({ state: 'failed', sellable: null, available: 0 }), t).tone, 'danger');
  assert.equal(batchStateInfo(row({ state: 'empty', sellable: null, available: 0 }), t).tone, 'muted');
});

test('rien à distribuer tant que la création n’est pas finie ou qu’il ne reste rien', () => {
  assert.equal(canDistribute(row()), true);
  assert.equal(canDistribute(row({ state: 'generating' })), false);
  assert.equal(canDistribute(row({ available: 0 })), false);
});

test('le mois est capitalisé', () => {
  const label = monthLabel('2026-12', 'fr-FR', 'long');
  assert.equal(label, label.charAt(0).toUpperCase() + label.slice(1));
  assert.match(label, /2026/);
});

test('le message de suppression énumère ce qui est épargné', () => {
  const msg = buildDeletionMessage(t, 'fichiers.cleanupMessageEligible', {
    eligible: 3,
    keptForHistory: 2,
    connectedNow: 1,
  });
  const lines = msg.split('\n\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'fichiers.cleanupMessageEligible(count=3)');
  assert.match(lines[1], /protectedHistoryLine\(count=2\)/);
  assert.match(lines[2], /protectedConnectedLine\(count=1\)/);
});

test('rien de protégé, rien d’annoncé', () => {
  const msg = buildDeletionMessage(t, 'k', { eligible: 5, keptForHistory: 0, connectedNow: 0 });
  assert.equal(msg, 'k(count=5)');
});

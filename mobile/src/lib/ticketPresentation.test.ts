import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasValidityWindow, isTicketActionable, ticketMetaLine } from './ticketPresentation.ts';

test('ligne de forfait : nom, durée lisible et prix séparé par des points médians', () => {
  const line = ticketMetaLine({ name: 'Journée', durationMinutes: 1440, priceXof: 500 }, 'fr');
  assert.equal(line, 'Journée · 1 j · 500 FCFA');
});

test('ligne de forfait : prix formaté selon la langue, jamais brut', () => {
  const fr = ticketMetaLine({ name: 'Semaine', durationMinutes: 10080, priceXof: 12500 }, 'fr');
  assert.match(fr, /12\s?500 FCFA/);
  assert.doesNotMatch(fr, /12500/);
});

test('ligne de forfait : durées courtes en heures et minutes', () => {
  assert.equal(ticketMetaLine({ name: '2h', durationMinutes: 150, priceXof: 100 }, 'fr'), '2h · 2 h 30 min · 100 FCFA');
});

test('un ticket annulé ne propose plus aucune action', () => {
  assert.equal(isTicketActionable('REVOKED'), false);
  for (const status of ['GENERATED', 'ACTIVE', 'USED', 'EXPIRED'] as const) {
    assert.equal(isTicketActionable(status), true);
  }
});

test('pas de fenêtre de validité pour un ticket révoqué ou absent du routeur', () => {
  assert.equal(hasValidityWindow('REVOKED'), false);
  assert.equal(hasValidityWindow('UNAVAILABLE'), false);
  for (const state of ['AVAILABLE', 'IN_USE', 'ENDED', 'EXPIRED'] as const) {
    assert.equal(hasValidityWindow(state), true);
  }
});

test('les écrans de ticket rendent le code copiable et gardent la MAC masquée', () => {
  const root = join(import.meta.dirname, '..', '..');
  const verify = readFileSync(join(root, 'app', 'verify-ticket.tsx'), 'utf8');
  const row = readFileSync(join(root, 'src', 'components', 'tickets', 'TicketRow.tsx'), 'utf8');
  const lot = readFileSync(join(root, 'app', 'lot-tickets.tsx'), 'utf8');
  // Le code du ticket doit rester copiable en entier…
  assert.match(verify, /CopyLine/);
  // …mais la MAC du client reste masquée : cet écran peut être tenu par un
  // vendeur employé, qui n'a pas à lire l'identifiant matériel complet.
  assert.match(verify, /maskMac\(s\.macAddress\)/);
  assert.match(row, /CopyLine/);
  // Régression ticketSearch : la pagination par curseur doit rester intacte.
  assert.doesNotMatch(lot, /maxPages/);
});

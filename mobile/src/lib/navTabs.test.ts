import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveNavTab } from './navTabs.ts';

test('the app home highlights Accueil', () => {
  assert.equal(resolveNavTab('index', true), 'home');
});

test('router screens highlight Réseau, not Accueil', () => {
  assert.equal(resolveNavTab('index', false), 'network');
  assert.equal(resolveNavTab('plans', false), 'network');
  assert.equal(resolveNavTab('routeurs', true), 'network');
});

test('ticket creation highlights Vendre', () => {
  assert.equal(resolveNavTab('tickets', false), 'sell');
});

test('report and ticket batches highlight Ventes', () => {
  assert.equal(resolveNavTab('rapport', true), 'sales');
  assert.equal(resolveNavTab('fichiers', false), 'sales');
});

test('account maps to Compte, unknown keys to nothing', () => {
  assert.equal(resolveNavTab('account', true), 'account');
  assert.equal(resolveNavTab(undefined, false), undefined);
  assert.equal(resolveNavTab('unknown', false), undefined);
});

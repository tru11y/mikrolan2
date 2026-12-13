import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveNavTab } from './navTabs.ts';

test('the app home highlights Accueil', () => {
  assert.equal(resolveNavTab('index', true), 'home');
});

test('router screens highlight Routeurs, not Accueil', () => {
  assert.equal(resolveNavTab('index', false), 'routers');
  assert.equal(resolveNavTab('plans', false), 'routers');
  assert.equal(resolveNavTab('routeurs', true), 'routers');
});

test('ticket screens, files included, highlight Tickets', () => {
  assert.equal(resolveNavTab('tickets', false), 'tickets');
  assert.equal(resolveNavTab('fichiers', false), 'tickets');
});

test('report and account map to their tabs', () => {
  assert.equal(resolveNavTab('rapport', true), 'report');
  assert.equal(resolveNavTab('account', true), 'account');
});

test('screens without a key highlight nothing', () => {
  assert.equal(resolveNavTab(undefined, false), undefined);
  assert.equal(resolveNavTab('unknown', false), undefined);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAppLanguage, resolveStoredLanguage } from './appLanguage.ts';

test('a saved language is restored on startup', () => {
  assert.equal(resolveStoredLanguage('en'), 'en');
  assert.equal(resolveStoredLanguage('fr'), 'fr');
});

test('a missing or unknown saved value falls back to French', () => {
  assert.equal(resolveStoredLanguage(null), 'fr');
  assert.equal(resolveStoredLanguage(undefined), 'fr');
  assert.equal(resolveStoredLanguage(''), 'fr');
  assert.equal(resolveStoredLanguage('de'), 'fr');
  assert.equal(resolveStoredLanguage('EN'), 'fr');
});

test('only the two shipped languages are accepted', () => {
  assert.equal(isAppLanguage('fr'), true);
  assert.equal(isAppLanguage('en'), true);
  assert.equal(isAppLanguage('es'), false);
  assert.equal(isAppLanguage(42), false);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canPurchaseInApp, googleSignInAvailable, usesApkReleases } from './platformPolicy.ts';

test('usesApkReleases : jamais sur iOS', () => {
  assert.equal(usesApkReleases('ios'), false);
  assert.equal(usesApkReleases('android'), true);
  assert.equal(usesApkReleases('web'), true);
});

test('canPurchaseInApp : aucun achat sur iOS', () => {
  assert.equal(canPurchaseInApp('ios'), false);
  assert.equal(canPurchaseInApp('android'), true);
  assert.equal(canPurchaseInApp('web'), true);
});

test('googleSignInAvailable : iOS exige un client iOS', () => {
  assert.equal(googleSignInAvailable('ios', { web: 'w' }), false);
  assert.equal(googleSignInAvailable('ios', { web: 'w', ios: 'i' }), true);
  assert.equal(googleSignInAvailable('android', { web: 'w' }), true);
  assert.equal(googleSignInAvailable('android', {}), false);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { googleSignInAvailable, usesApkReleases } from './platformPolicy.ts';

test('usesApkReleases : jamais sur iOS', () => {
  assert.equal(usesApkReleases('ios'), false);
  assert.equal(usesApkReleases('android'), true);
  assert.equal(usesApkReleases('web'), true);
});

test('googleSignInAvailable : iOS exige un client iOS', () => {
  assert.equal(googleSignInAvailable('ios', { web: 'w' }), false);
  assert.equal(googleSignInAvailable('ios', { web: 'w', ios: 'i' }), true);
  assert.equal(googleSignInAvailable('android', { web: 'w' }), true);
  assert.equal(googleSignInAvailable('android', {}), false);
});

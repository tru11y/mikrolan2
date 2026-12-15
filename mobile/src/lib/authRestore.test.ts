import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchProfileWithRetry,
  isTransientError,
  bootstrapRestoreAction,
  interceptorRefreshOutcome,
  isReauthChallenge,
} from './authRestore.ts';

const http = (status: number) => ({ response: { status } });
const noSleep = async () => {};

test('erreurs transitoires : réseau, délai, 408, 429, 5xx', () => {
  assert.equal(isTransientError(new Error('Network Error')), true);
  assert.equal(isTransientError({ code: 'ECONNABORTED' }), true);
  for (const s of [408, 429, 500, 502, 503, 504]) assert.equal(isTransientError(http(s)), true, String(s));
});

test('rejets définitifs : 400, 401, 403, 404', () => {
  for (const s of [400, 401, 403, 404]) assert.equal(isTransientError(http(s)), false, String(s));
});

test('marqueur isTransient : reclasse transitoire même sur un 401 (refresh injoignable)', () => {
  assert.equal(isTransientError({ isTransient: true }), true);
  assert.equal(isTransientError({ isTransient: true, response: { status: 401 } }), true);
});

test('relecture du profil : succès après 2 pannes réseau', async () => {
  let calls = 0;
  const waits: number[] = [];
  const out = await fetchProfileWithRetry(
    async () => {
      calls++;
      if (calls < 3) throw new Error('Network Error');
      return 'profil';
    },
    { sleep: async (ms) => void waits.push(ms) },
  );
  assert.equal(out, 'profil');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1000, 2500]);
});

test('relecture du profil : un 401 n’est jamais réessayé', async () => {
  let calls = 0;
  await assert.rejects(
    fetchProfileWithRetry(async () => { calls++; throw http(401); }, { sleep: noSleep }),
  );
  assert.equal(calls, 1);
});

test('relecture du profil : pannes persistantes → erreur rendue après les essais prévus', async () => {
  let calls = 0;
  await assert.rejects(fetchProfileWithRetry(async () => { calls++; throw http(503); }, { sleep: noSleep }));
  assert.equal(calls, 3);
});

test('le démarrage de l’app n’efface pas les jetons sur une erreur transitoire (retry), purge sinon', () => {
  assert.equal(bootstrapRestoreAction(new Error('Network Error')), 'retry-pending');
  assert.equal(bootstrapRestoreAction(http(503)), 'retry-pending');
  assert.equal(bootstrapRestoreAction(http(401)), 'purge');
});

test('l’intercepteur ne vide pas la session quand le rafraîchissement échoue sur le réseau (transient → reject sans purge)', () => {
  assert.equal(interceptorRefreshOutcome('transient', true), 'reject');
  assert.equal(interceptorRefreshOutcome(null, true), 'purge-and-reject');
  assert.equal(interceptorRefreshOutcome({ accessToken: 'a' }, false), 'retry');
});

test('un 401 de ré-authentification (mauvais mot de passe, 2FA) ne vaut pas session perdue', () => {
  assert.equal(isReauthChallenge(401, 'AUTH_WRONG_PASSWORD'), true);
  assert.equal(isReauthChallenge(401, 'AUTH_MFA_REQUIRED'), true);
  assert.equal(isReauthChallenge(401, 'AUTH_MFA_INVALID'), true);
  // Jeton expiré ou révoqué : toujours le chemin refresh / purge.
  assert.equal(isReauthChallenge(401, 'AUTH_TOKEN_EXPIRED'), false);
  assert.equal(isReauthChallenge(401, undefined), false);
  assert.equal(isReauthChallenge(403, 'AUTH_MFA_REQUIRED'), false);
});

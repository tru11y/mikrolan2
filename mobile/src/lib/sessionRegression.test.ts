import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchProfileWithRetry,
  isTransientError,
  classifyRefreshError,
  interceptorRefreshOutcome,
  bootstrapRestoreAction,
  shouldPurgeOnReconnect,
} from './authRestore.ts';
import { isHeartbeat } from './liveEvents.ts';

/**
 * Non-régression des 2 causes récurrentes de déconnexion automatique intempestive côté mobile.
 *
 * (a) « flip » heartbeat ~5 min : un keepalive HEARTBEAT du flux SSE routeur ne doit
 *     JAMAIS être interprété comme un événement d'état ni muter / vider le cache.
 * (b) faux logout hors-ligne (corrigé en 1.2.7-52, PR #175/#176) : une erreur réseau / délai /
 *     panne serveur (≠ refresh token réellement expiré) ne doit JAMAIS déclencher clearAuthTokens
 *     ni la purge de session côté client ; seul un rejet explicite 401/403 déconnecte.
 *
 * Convention identique au reste de la suite (node --test --experimental-strip-types) :
 * tests de fonctions pures sans dépendance + assertions statiques sur les modules qui
 * importent React Native / axios et ne sont donc pas chargeables hors runtime Expo.
 */

const http = (status: number) => ({ response: { status } });
const noSleep = async () => {};

// ───────────────────────── (b) faux logout hors-ligne ─────────────────────────

test('regression-b : hors-ligne / délai / 5xx = transitoire → session CONSERVÉE (jamais un vrai logout)', () => {
  // Pas de réponse serveur = réseau coupé ou délai : on garde la session.
  assert.equal(isTransientError(new Error('Network Error')), true);
  assert.equal(isTransientError({ code: 'ECONNABORTED' }), true);
  assert.equal(isTransientError(undefined), true);
  for (const s of [408, 429, 500, 502, 503, 504]) assert.equal(isTransientError(http(s)), true, String(s));
});

test('regression-b : refresh réellement expiré (401/403) N\'EST PAS transitoire → déconnexion légitime', () => {
  for (const s of [400, 401, 403, 404]) assert.equal(isTransientError(http(s)), false, String(s));
});

test('regression-b : une panne réseau transitoire au démarrage se rejoue et restaure la session sans la purger', async () => {
  let calls = 0;
  const profile = await fetchProfileWithRetry(
    async () => {
      calls++;
      if (calls < 3) throw new Error('Network Error'); // offline, puis retour réseau
      return { user: { role: 'OWNER' } };
    },
    { sleep: noSleep },
  );
  assert.deepEqual(profile, { user: { role: 'OWNER' } });
  assert.equal(calls, 3);
});

test('regression-b : un 401 au démarrage remonte immédiatement (pas de retry masquant une vraie expiration)', async () => {
  let calls = 0;
  await assert.rejects(fetchProfileWithRetry(async () => { calls++; throw http(401); }, { sleep: noSleep }));
  assert.equal(calls, 1);
});

test('regression-b : classifyRefreshError — transitoire garde la session, 401/403 purge, autre rejet sans purge', () => {
  // refreshTokens() consomme cette décision : transitoire → jamais de clearAuthTokens.
  for (const e of [new Error('Network Error'), { code: 'ECONNABORTED' }, undefined, http(408), http(429), http(500), http(503)]) {
    assert.equal(classifyRefreshError(e), 'transient');
  }
  assert.equal(classifyRefreshError(http(401)), 'purge');
  assert.equal(classifyRefreshError(http(403)), 'purge');
  for (const s of [400, 404, 409]) assert.equal(classifyRefreshError(http(s)), 'noop', String(s));
});

test('regression-b : interceptorRefreshOutcome — « transient » rejette sans purge ; échec purge seulement si initiateur ; succès rejoue', () => {
  assert.equal(interceptorRefreshOutcome('transient', true), 'reject');
  assert.equal(interceptorRefreshOutcome('transient', false), 'reject');
  assert.equal(interceptorRefreshOutcome(null, true), 'purge-and-reject');
  assert.equal(interceptorRefreshOutcome(null, false), 'reject');
  assert.equal(interceptorRefreshOutcome({ accessToken: 'a', refreshToken: 'r' }, true), 'retry');
});

test('regression-b : bootstrapRestoreAction — transitoire garde la session (retry), non transitoire purge', () => {
  // Le bootstrap branche sur retry-pending (setRestorePending, pas de purge) vs purge.
  for (const e of [new Error('Network Error'), { code: 'ECONNABORTED' }, undefined, http(503), http(429)]) {
    assert.equal(bootstrapRestoreAction(e), 'retry-pending');
  }
  for (const s of [400, 401, 403, 404]) assert.equal(bootstrapRestoreAction(http(s)), 'purge', String(s));
});

test('regression-b : shouldPurgeOnReconnect — ne purge QUE si actif ET non transitoire', () => {
  // Retour réseau NetInfo : un échec transitoire (ou écran inactif) ne purge jamais.
  assert.equal(shouldPurgeOnReconnect(http(401), true), true);
  assert.equal(shouldPurgeOnReconnect(http(401), false), false); // inactif → pas de purge
  assert.equal(shouldPurgeOnReconnect(new Error('Network Error'), true), false); // transitoire → pas de purge
  assert.equal(shouldPurgeOnReconnect(http(503), true), false);
});

// ───────────────────────── (a) flip heartbeat ~5 min ─────────────────────────

test('regression-a : un keepalive HEARTBEAT est reconnu (return immédiat des deux canaux SSE)', () => {
  // Les deux handlers appellent isHeartbeat au tout début et renvoient si vrai :
  // ni le cache routeur (setQueryData) ni le traitement d'évènement ne sont atteints.
  assert.equal(isHeartbeat('HEARTBEAT'), true);
});

test('regression-a : tout évènement d\'état N\'EST PAS un heartbeat → il est traité normalement', () => {
  for (const t of [
    'VOUCHER_ACTIVATED',
    'SESSION_ENDED',
    'SUBSCRIPTION_ACTIVATED',
    'UPGRADE_REQUESTED',
    'ROUTER_OFFLINE',
    'ROUTER_ONLINE',
  ]) {
    assert.equal(isHeartbeat(t), false, t);
  }
  assert.equal(isHeartbeat(undefined), false);
  assert.equal(isHeartbeat(null), false);
  assert.equal(isHeartbeat(''), false);
});

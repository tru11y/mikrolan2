import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchProfileWithRetry, isTransientError } from './authRestore.ts';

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
const root = join(import.meta.dirname, '..', '..');
const readSrc = (...p: string[]) => readFileSync(join(root, 'src', ...p), 'utf8');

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

test('regression-b statique : refreshTokens ne vide la session QUE sur 401/403, et renvoie « transient » sur réseau', () => {
  const src = readSrc('lib', 'api.ts');
  // Branche transitoire : retour anticipé AVANT tout clearAuthTokens.
  assert.match(src, /if \(isTransientError\(err\)\) return 'transient';/);
  // La purge de jetons est strictement conditionnée au rejet explicite 401/403.
  assert.match(src, /if \(status === 401 \|\| status === 403\) \{\s*await clearAuthTokens\(true\);/);
});

test('regression-b statique : l\'intercepteur réseau re-rejette sur « transient » sans toucher aux jetons', () => {
  const src = readSrc('lib', 'api.ts');
  assert.match(src, /if \(refreshed === 'transient'\) return Promise\.reject\(error\);/);
  // clearAuthTokens au refresh raté n'est atteint qu'après avoir écarté le cas transitoire.
  const flipIdx = src.indexOf("refreshed === 'transient'");
  const clearIdx = src.indexOf('if (isInitiator) await clearAuthTokens(true);');
  assert.ok(flipIdx !== -1 && clearIdx !== -1 && flipIdx < clearIdx);
});

test('regression-b statique : le bootstrap garde les jetons sur erreur transitoire (branche Réessayer, pas de purge)', () => {
  const src = readSrc('providers', 'auth-provider.tsx');
  const catchIdx = src.indexOf("reportSilent('auth.restore-session', e);");
  const block = src.slice(catchIdx, catchIdx + 700);
  assert.match(block, /if \(isTransientError\(e\)\) \{/);
  assert.match(block, /setRestorePending\(true\)/);
  // La purge n'existe que dans le `else` (rejet non transitoire).
  assert.equal(/if \(isTransientError\(e\)\) \{[\s\S]*?await clearAuthTokens\(\);[\s\S]*?\} else/.test(block), false);
  assert.match(block, /\} else \{\s*await clearAuthTokens\(\);/);
});

test('regression-b statique : au retour réseau, un échec transitoire ne purge pas la session', () => {
  const src = readSrc('providers', 'auth-provider.tsx');
  // Dans le catch de reconnexion NetInfo : retour anticipé si transitoire, avant clearAuthTokens.
  assert.match(src, /if \(isTransientError\(e\) \|\| !active\) return;\s*await clearAuthTokens\(\);/);
});

// ───────────────────────── (a) flip heartbeat ~5 min ─────────────────────────

test('regression-a statique : un message SSE HEARTBEAT est ignoré (return) et ne mute jamais le cache', () => {
  const src = readSrc('hooks', 'use-router-live.ts');
  assert.match(src, /if \(message\.event === 'HEARTBEAT'\) return;/);
  // Le return HEARTBEAT précède le JSON.parse / setQueryData : aucun flip possible.
  const hbIdx = src.indexOf("message.event === 'HEARTBEAT'");
  const mutateIdx = src.indexOf('qc.setQueryData');
  assert.ok(hbIdx !== -1 && mutateIdx !== -1 && hbIdx < mutateIdx);
});

test('regression-a statique : HEARTBEAT reconnu comme keepalive côté provider temps-réel (no-op)', () => {
  const src = readSrc('providers', 'live-events-provider.tsx');
  assert.match(src, /if \(event\.type === 'HEARTBEAT'\) return;/);
});

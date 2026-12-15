import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmWithRetry, finalGenerationOutcome, shouldPushViaLan } from './voucherGeneration.ts';

// Exécuté par le runtime TypeScript natif de Node (>=22), comme metricsCsvRows.test.ts :
//   node --test src/lib/voucherGeneration.test.ts

const PUSH = {
  userProfile: 'p1',
  limitUptime: '60m',
  comment: 'mikrolan:batch',
};

test('LOCAL : lot GENERATING, push serveur absent, payload présent => le téléphone pousse en LAN', () => {
  assert.equal(shouldPushViaLan({ pushedByServer: false, push: PUSH }), true);
});

test('REMOTE COMPLETED / PARTIAL / FAILED : le serveur a déjà poussé => jamais de second push LAN', () => {
  // `push` est undefined quand le serveur a poussé, mais même un payload résiduel ne doit rien déclencher.
  for (const push of [undefined, PUSH]) {
    assert.equal(shouldPushViaLan({ pushedByServer: true, push }), false);
  }
});

test('LOCAL sans payload de push : rien à pousser', () => {
  assert.equal(shouldPushViaLan({ pushedByServer: false, push: undefined }), false);
});

test('issue finale LOCAL COMPLETED : 10 préparés, 10 confirmés', () => {
  assert.equal(finalGenerationOutcome(10, 10), 'SUCCESS');
});

test('issue finale LOCAL PARTIAL : 10 préparés, 8 confirmés', () => {
  assert.equal(finalGenerationOutcome(10, 8), 'PARTIAL_SUCCESS');
});

test('issue finale LOCAL FAILED : 10 préparés, 0 confirmé', () => {
  assert.equal(finalGenerationOutcome(10, 0), 'FAILED');
});

test('issue finale REMOTE : mêmes règles, calculées sur les tickets provisionnés', () => {
  assert.equal(finalGenerationOutcome(10, 10), 'SUCCESS');
  assert.equal(finalGenerationOutcome(10, 8), 'PARTIAL_SUCCESS');
  assert.equal(finalGenerationOutcome(10, 0), 'FAILED');
});

const noSleep = async () => undefined;

test('confirmation LAN : un échec passager est réessayé puis réussit (regression audit-p1 confirm)', async () => {
  let calls = 0;
  const res = await confirmWithRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw new Error('network');
      return 'ok';
    },
    { attempts: 3, delayMs: 0, isRetryable: () => true, sleep: noSleep },
  );
  assert.equal(res, 'ok');
  assert.equal(calls, 3);
});

test('confirmation LAN : un refus métier n\'est pas réessayé (regression audit-p1 confirm)', async () => {
  let calls = 0;
  await assert.rejects(
    confirmWithRetry(
      async () => {
        calls += 1;
        throw new Error('409');
      },
      { attempts: 3, delayMs: 0, isRetryable: () => false, sleep: noSleep },
    ),
    /409/,
  );
  assert.equal(calls, 1);
});

test('confirmation LAN : abandon après le nombre d\'essais prévu (regression audit-p1 confirm)', async () => {
  let calls = 0;
  await assert.rejects(
    confirmWithRetry(
      async () => {
        calls += 1;
        throw new Error('network');
      },
      { attempts: 3, delayMs: 0, isRetryable: () => true, sleep: noSleep },
    ),
    /network/,
  );
  assert.equal(calls, 3);
});

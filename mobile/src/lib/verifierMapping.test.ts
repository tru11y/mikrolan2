// Pure-function tests runnable without jest/vitest:
//   node --test --experimental-strip-types mobile/src/lib/verifierMapping.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  actionLabel,
  httpErrorView,
  isValidLength,
  normalizeTicketCode,
  verdictView,
  KNOWN_STATUSES,
} from './verifierMapping.ts';
import type { TicketVerificationResponse } from './api.ts';

function mkRes(
  status: TicketVerificationResponse['status'],
  action: TicketVerificationResponse['recommendedAction'],
): TicketVerificationResponse {
  return { status, message: 'ignored-by-mapping', recommendedAction: action };
}

test('normalizeTicketCode trims surrounding whitespace', () => {
  assert.equal(normalizeTicketCode('  ABC123  '), 'ABC123');
});

test('normalizeTicketCode preserves case and inner spaces', () => {
  assert.equal(normalizeTicketCode(' AbC 12 3 '), 'AbC 12 3');
});

test('isValidLength rejects empty / whitespace-only / too long', () => {
  assert.equal(isValidLength(''), false);
  assert.equal(isValidLength('   '), false);
  assert.equal(isValidLength('A'.repeat(65)), false);
  assert.equal(isValidLength('A'.repeat(64)), true);
  assert.equal(isValidLength('ABC123'), true);
});

test('verdictView VALID → success + ALLOW_CUSTOMER key', () => {
  const v = verdictView(mkRes('VALID', 'ALLOW_CUSTOMER'));
  assert.equal(v.title, 'verifier.result.VALID');
  assert.equal(v.tone, 'success');
  assert.equal(v.actionLabel, 'verifier.action.ALLOW_CUSTOMER');
  assert.equal(v.subtitle, null);
});

test('verdictView ALREADY_USED → warning + DO_NOT_REPLACE', () => {
  const v = verdictView(mkRes('ALREADY_USED', 'DO_NOT_REPLACE'));
  assert.equal(v.title, 'verifier.result.ALREADY_USED');
  assert.equal(v.tone, 'warning');
  assert.equal(v.actionLabel, 'verifier.action.DO_NOT_REPLACE');
});

test('verdictView EXPIRED → danger + SELL_NEW_TICKET', () => {
  const v = verdictView(mkRes('EXPIRED', 'SELL_NEW_TICKET'));
  assert.equal(v.title, 'verifier.result.EXPIRED');
  assert.equal(v.tone, 'danger');
  assert.equal(v.actionLabel, 'verifier.action.SELL_NEW_TICKET');
});

test('verdictView NOT_FOUND → muted + check-code subtitle', () => {
  const v = verdictView(mkRes('NOT_FOUND', 'CHECK_ENTERED_CODE'));
  assert.equal(v.title, 'verifier.result.NOT_FOUND');
  assert.equal(v.tone, 'muted');
  assert.equal(v.subtitle, 'verifier.result.NOT_FOUND_SUB');
});

test('verdictView TEMPORARILY_UNAVAILABLE → primary + retry subtitle', () => {
  const v = verdictView(mkRes('TEMPORARILY_UNAVAILABLE', 'RETRY_LATER'));
  assert.equal(v.title, 'verifier.result.TEMPORARILY_UNAVAILABLE');
  assert.equal(v.tone, 'primary');
  assert.equal(v.subtitle, 'verifier.result.TEMPORARILY_UNAVAILABLE_SUB');
});

test('verdictView never surfaces the server message field', () => {
  const v = verdictView({
    status: 'VALID',
    message: 'MALICIOUS SERVER TEXT',
    recommendedAction: 'ALLOW_CUSTOMER',
  });
  assert.notEqual(v.title, 'MALICIOUS SERVER TEXT');
  assert.notEqual(v.actionLabel, 'MALICIOUS SERVER TEXT');
});

test('httpErrorView 400 → warning, non-blocking', () => {
  const e = httpErrorView(400);
  assert.equal(e.blocking, false);
  assert.equal(e.tone, 'warning');
});

test('httpErrorView 403 → blocking + generic', () => {
  const e = httpErrorView(403);
  assert.equal(e.blocking, true);
  assert.equal(e.tone, 'danger');
  // Generic text: no internal guard reason leaked.
  assert.ok(!/scope|assignment|suspend|tenant/i.test(e.subtitle));
});

test('httpErrorView 429 → warning, non-blocking', () => {
  const e = httpErrorView(429);
  assert.equal(e.blocking, false);
  assert.equal(e.tone, 'warning');
});

test('httpErrorView network/500 (undefined status) → neutral retry', () => {
  const e = httpErrorView(undefined);
  assert.equal(e.blocking, false);
  assert.equal(e.tone, 'primary');
});

test('KNOWN_STATUSES exhaustive — matches the public contract', () => {
  assert.deepEqual([...KNOWN_STATUSES], [
    'VALID',
    'ALREADY_USED',
    'EXPIRED',
    'NOT_FOUND',
    'TEMPORARILY_UNAVAILABLE',
  ]);
});

test('actionLabel covers all stable codes', () => {
  assert.equal(actionLabel('ALLOW_CUSTOMER'), 'verifier.action.ALLOW_CUSTOMER');
  assert.equal(actionLabel('DO_NOT_REPLACE'), 'verifier.action.DO_NOT_REPLACE');
  assert.equal(actionLabel('SELL_NEW_TICKET'), 'verifier.action.SELL_NEW_TICKET');
  assert.equal(actionLabel('RETRY_LATER'), 'verifier.action.RETRY_LATER');
  assert.equal(actionLabel('CHECK_ENTERED_CODE'), 'verifier.action.CHECK_ENTERED_CODE');
});

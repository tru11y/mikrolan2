import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLastBatch, serializeLastBatch } from './lastBatch.ts';

const ok = { routerId: 'r1', planId: 'p1', quantity: 50, format: 'pdf' as const };

test('a saved batch round-trips', () => {
  assert.deepEqual(parseLastBatch(serializeLastBatch(ok)), ok);
});

test('only the four known fields are stored', () => {
  const raw = serializeLastBatch({ ...ok, code: 'SECRET' } as typeof ok);
  assert.equal(raw.includes('SECRET'), false);
});

test('missing or corrupt values are ignored', () => {
  assert.equal(parseLastBatch(null), null);
  assert.equal(parseLastBatch(''), null);
  assert.equal(parseLastBatch('{not json'), null);
  assert.equal(parseLastBatch('42'), null);
  assert.equal(parseLastBatch(JSON.stringify({ ...ok, routerId: '' })), null);
  assert.equal(parseLastBatch(JSON.stringify({ ...ok, format: 'thermal' })), null);
});

test('quantities outside 1 to 500 are rejected', () => {
  assert.equal(parseLastBatch(JSON.stringify({ ...ok, quantity: 0 })), null);
  assert.equal(parseLastBatch(JSON.stringify({ ...ok, quantity: 501 })), null);
  assert.equal(parseLastBatch(JSON.stringify({ ...ok, quantity: 2.5 })), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderForAttention } from './homeNetwork.ts';

const health = (r: { h: string }) => r.h;

test('offline routers come first, then unknown, then online', () => {
  const out = orderForAttention([{ h: 'ONLINE' }, { h: 'UNKNOWN' }, { h: 'OFFLINE' }], health);
  assert.deepEqual(out.map(health), ['OFFLINE', 'UNKNOWN', 'ONLINE']);
});

test('the original order is kept within a group', () => {
  const out = orderForAttention(
    [{ h: 'ONLINE', n: 'a' }, { h: 'OFFLINE', n: 'b' }, { h: 'ONLINE', n: 'c' }, { h: 'OFFLINE', n: 'd' }],
    health,
  );
  assert.deepEqual(out.map((r) => r.n), ['b', 'd', 'a', 'c']);
});

test('the input list is not modified', () => {
  const input = [{ h: 'ONLINE' }, { h: 'OFFLINE' }];
  orderForAttention(input, health);
  assert.deepEqual(input.map(health), ['ONLINE', 'OFFLINE']);
});

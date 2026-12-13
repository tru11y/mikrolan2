import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextBatchSort, sortBatches, toBatchRow } from './batchList.ts';

const b = (id: string, day: number, provisionedCount: number) => ({
  id,
  createdAt: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`,
  provisionedCount,
});

test('most recent first by default', () => {
  assert.deepEqual(sortBatches([b('a', 1, 5), b('c', 3, 1), b('b', 2, 9)], 'recent').map((x) => x.id), ['c', 'b', 'a']);
});

test('oldest first', () => {
  assert.deepEqual(sortBatches([b('c', 3, 1), b('a', 1, 5)], 'oldest').map((x) => x.id), ['a', 'c']);
});

test('largest first, then most recent on a tie', () => {
  assert.deepEqual(
    sortBatches([b('a', 1, 5), b('b', 2, 50), b('c', 3, 5)], 'largest').map((x) => x.id),
    ['b', 'c', 'a'],
  );
});

test('sorting does not modify the input', () => {
  const input = [b('a', 1, 1), b('b', 2, 2)];
  sortBatches(input, 'recent');
  assert.deepEqual(input.map((x) => x.id), ['a', 'b']);
});

test('the sort button cycles through the three orders', () => {
  assert.equal(nextBatchSort('recent'), 'oldest');
  assert.equal(nextBatchSort('oldest'), 'largest');
  assert.equal(nextBatchSort('largest'), 'recent');
});

test('a row shows the plan and the tickets really available', () => {
  const row = toBatchRow({
    id: 'x',
    seq: 14,
    planId: 'p',
    routerId: 'r',
    quantity: 100,
    generated: 100,
    voucherCount: 100,
    provisionedCount: 96,
    status: 'PARTIAL_SUCCESS',
    createdAt: '2026-12-09T09:05:00Z',
    completedAt: null,
    plan: { name: '1 heure', priceXof: 200 },
  });
  assert.equal(row.planName, '1 heure');
  assert.equal(row.available, 96);
  assert.equal(row.requested, 100);
  assert.equal(row.state, 'partial');
});

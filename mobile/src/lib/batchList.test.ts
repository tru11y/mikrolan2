import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByMonth, monthKey, monthOptions, nextBatchSort, sortBatches, toBatchRow } from './batchList.ts';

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


const lot = (id: string, iso: string, provisionedCount = 10) => ({ id, createdAt: iso, provisionedCount });

test('month key comes from the batch date', () => {
  assert.equal(monthKey('2026-12-13T10:00:00'), '2026-12');
  assert.equal(monthKey('2026-01-02T10:00:00'), '2026-01');
});

test('month options list each month once, most recent first, with its count', () => {
  const out = monthOptions([lot('a', '2026-11-03T10:00:00'), lot('b', '2026-12-01T10:00:00'), lot('c', '2026-11-20T10:00:00')]);
  assert.deepEqual(out, [{ key: '2026-12', lots: 1 }, { key: '2026-11', lots: 2 }]);
});

test('batches are grouped by month with their ticket total', () => {
  const groups = groupByMonth(
    [lot('a', '2026-11-03T10:00:00', 100), lot('b', '2026-12-01T10:00:00', 1), lot('c', '2026-11-20T10:00:00', 50)],
    'recent',
    null,
  );
  assert.deepEqual(groups.map((g) => [g.key, g.items.map((x) => x.id), g.tickets]), [
    ['2026-12', ['b'], 1],
    ['2026-11', ['c', 'a'], 150],
  ]);
});

test('a chosen month keeps only its batches', () => {
  const groups = groupByMonth([lot('a', '2026-11-03T10:00:00'), lot('b', '2026-12-01T10:00:00')], 'recent', '2026-11');
  assert.deepEqual(groups.map((g) => g.key), ['2026-11']);
});

test('oldest first starts with the oldest month', () => {
  const groups = groupByMonth([lot('a', '2026-11-03T10:00:00'), lot('b', '2026-12-01T10:00:00')], 'oldest', null);
  assert.deepEqual(groups.map((g) => g.key), ['2026-11', '2026-12']);
});

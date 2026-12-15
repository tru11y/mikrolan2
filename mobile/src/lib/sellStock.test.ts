import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stockByPlan } from './sellStock.ts';

const batch = (planId: string, name: string, priceXof: number, sellableCount?: number) => ({
  planId,
  plan: { name, priceXof },
  ...(sellableCount === undefined ? {} : { sellableCount }),
});

test('stock adds up every batch of the same plan', () => {
  assert.deepEqual(stockByPlan([batch('p1', '1 day', 300, 4), batch('p1', '1 day', 300, 6)]), [
    { planId: 'p1', name: '1 day', priceXof: 300, count: 10 },
  ]);
});

test('stock is ordered from the best supplied plan down', () => {
  const stock = stockByPlan([
    batch('p1', '1 day', 300, 2),
    batch('p2', '3 days', 500, 9),
    batch('p3', '1 week', 1000, 5),
  ]);
  assert.deepEqual(
    stock.map((s) => s.name),
    ['3 days', '1 week', '1 day'],
  );
});

test('plans at equal stock keep a stable alphabetical order', () => {
  const stock = stockByPlan([batch('p2', '3 days', 500, 4), batch('p1', '1 day', 300, 4)]);
  assert.deepEqual(
    stock.map((s) => s.name),
    ['1 day', '3 days'],
  );
});

test('an empty or unknown batch never reaches the stock', () => {
  assert.deepEqual(stockByPlan([batch('p1', '1 day', 300, 0)]), []);
  assert.deepEqual(stockByPlan([batch('p1', '1 day', 300)]), []);
  assert.deepEqual(stockByPlan([]), []);
  assert.deepEqual(stockByPlan(undefined), []);
});

test('an unknown batch does not hide the stock of the other plans', () => {
  assert.deepEqual(stockByPlan([batch('p1', '1 day', 300), batch('p2', '3 days', 500, 7)]), [
    { planId: 'p2', name: '3 days', priceXof: 500, count: 7 },
  ]);
});

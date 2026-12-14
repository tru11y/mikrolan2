import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlanSlices, MAX_SLICES } from './planSlices.ts';

const p = (planId: string, salesCount: number) => ({ planId, name: planId.toUpperCase(), salesCount });

test('slices are sorted by tickets sold with rounded shares', () => {
  const out = buildPlanSlices([p('a', 10), p('b', 30), p('c', 60)], 'Autres');
  assert.deepEqual(out.map((s) => [s.key, s.count, s.percent]), [['c', 60, 60], ['b', 30, 30], ['a', 10, 10]]);
});

test('plans with no sale are left out, and no sale at all gives no slice', () => {
  assert.deepEqual(buildPlanSlices([p('a', 0), p('b', 5)], 'Autres').map((s) => s.key), ['b']);
  assert.deepEqual(buildPlanSlices([p('a', 0)], 'Autres'), []);
  assert.deepEqual(buildPlanSlices([], 'Autres'), []);
});

test('beyond six plans the smallest fold into one "others" slice', () => {
  const plans = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id, i) => p(id, 80 - i * 10));
  const out = buildPlanSlices(plans, 'Autres');
  assert.equal(out.length, MAX_SLICES);
  const others = out[out.length - 1];
  assert.equal(others.name, 'Autres');
  assert.equal(others.colorSlot, null);
  assert.equal(others.count, 30 + 20 + 10);
});

test('a plan keeps its colour when its rank changes', () => {
  const week = buildPlanSlices([p('a', 50), p('b', 10)], 'Autres');
  const day = buildPlanSlices([p('a', 1), p('b', 9)], 'Autres');
  const slot = (out: ReturnType<typeof buildPlanSlices>, k: string) => out.find((s) => s.key === k)?.colorSlot;
  assert.equal(slot(week, 'a'), slot(day, 'a'));
  assert.equal(slot(week, 'b'), slot(day, 'b'));
});

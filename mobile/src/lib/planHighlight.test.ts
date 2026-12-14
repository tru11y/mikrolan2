import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestSellerId } from './planHighlight.ts';

const ids = ['a', 'b', 'c'];

test('the best seller is the plan with the most sales', () => {
  assert.equal(bestSellerId([{ planId: 'a', salesCount: 3 }, { planId: 'b', salesCount: 9 }], ids), 'b');
});

test('no badge when nothing sold, or on a tie', () => {
  assert.equal(bestSellerId([], ids), null);
  assert.equal(bestSellerId([{ planId: 'a', salesCount: 0 }], ids), null);
  assert.equal(bestSellerId([{ planId: 'a', salesCount: 4 }, { planId: 'b', salesCount: 4 }], ids), null);
});

test('a plan of another router never wins the badge', () => {
  assert.equal(bestSellerId([{ planId: 'z', salesCount: 99 }, { planId: 'a', salesCount: 2 }], ids), 'a');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readyTickets, routerQuota } from './networkList.ts';

test('ready tickets add up the sellable count of every batch', () => {
  assert.equal(readyTickets([{ sellableCount: 10 }, { sellableCount: 0 }, { sellableCount: 5 }]), 15);
  assert.equal(readyTickets([]), 0);
});

test('ready tickets stay unknown while the server does not send the count', () => {
  assert.equal(readyTickets(undefined), null);
  assert.equal(readyTickets([{ sellableCount: 3 }, {}]), null);
});

test('router quota only exists when the plan sets a limit', () => {
  assert.equal(routerQuota(2, null), null);
  assert.deepEqual(routerQuota(2, 3), { count: 2, limit: 3, full: false });
  assert.deepEqual(routerQuota(3, 3), { count: 3, limit: 3, full: true });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByDay, oneLineBody } from './notificationGroups.ts';

const at = (y: number, m: number, d: number, h: number) => new Date(y, m - 1, d, h).toISOString();

test('notifications group into today, yesterday, then one group per older day', () => {
  const now = new Date(2026, 11, 13, 15);
  const items = [
    { id: 'a', createdAt: at(2026, 12, 13, 14) },
    { id: 'b', createdAt: at(2026, 12, 13, 1) },
    { id: 'c', createdAt: at(2026, 12, 12, 19) },
    { id: 'd', createdAt: at(2026, 12, 10, 9) },
    { id: 'e', createdAt: at(2026, 12, 10, 8) },
  ];
  const groups = groupByDay(items, now);
  assert.deepEqual(
    groups.map((g) => [g.day, g.items.map((i) => i.id)]),
    [['today', ['a', 'b']], ['yesterday', ['c']], ['older', ['d', 'e']]],
  );
});

test('body reads on one line without the repeated date', () => {
  assert.equal(oneLineBody('Routeur PLATEAU\n13/12/26 14:05:32\nForfait 1 day'), 'Routeur PLATEAU · Forfait 1 day');
  assert.equal(oneLineBody(''), '');
});

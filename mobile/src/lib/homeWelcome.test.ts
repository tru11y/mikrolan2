import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago, firstName, greetingKey, hourlySales, shortCode, startSteps } from './homeWelcome.ts';

test('good morning until 18:00, good evening after', () => {
  assert.equal(greetingKey(7), 'home.greetingMorning');
  assert.equal(greetingKey(17), 'home.greetingMorning');
  assert.equal(greetingKey(18), 'home.greetingEvening');
  assert.equal(greetingKey(23), 'home.greetingEvening');
});

test('first name comes from the person, then from the shop', () => {
  assert.equal(firstName('Awa Koné', 'Cyber Plateau'), 'Awa');
  assert.equal(firstName('  ', 'Cyber Plateau'), 'Cyber');
  assert.equal(firstName(null, null), '');
});

test('start steps follow router, plan, first sale', () => {
  assert.deepEqual(
    startSteps({ routers: 1, plans: 0, hasSale: false }).map((s) => [s.key, s.done]),
    [['router', true], ['plan', false], ['sale', false]],
  );
  assert.equal(startSteps({ routers: 2, plans: 3, hasSale: true }).every((s) => s.done), true);
});

test('codes are shortened on the home screen', () => {
  assert.equal(shortCode('3d53567933'), '3d5356…');
  assert.equal(shortCode('AB12'), 'AB12');
});

test('sale age reads in minutes, hours, then clock time', () => {
  const now = Date.parse('2026-12-13T14:00:00Z');
  assert.deepEqual(ago('2026-12-13T13:59:40Z', now), { kind: 'now' });
  assert.deepEqual(ago('2026-12-13T13:55:00Z', now), { kind: 'min', count: 5 });
  assert.deepEqual(ago('2026-12-13T11:10:00Z', now), { kind: 'h', count: 2 });
  assert.deepEqual(ago('2026-12-12T20:00:00Z', now), { kind: 'time' });
});

test('hourly sales fill 24 slots and ignore invalid hours', () => {
  const out = hourlySales([{ hour: 9, sales: 2 }, { hour: 9, sales: 1 }, { hour: 14, sales: 4 }, { hour: 30, sales: 9 }]);
  assert.equal(out.length, 24);
  assert.equal(out[9], 3);
  assert.equal(out[14], 4);
  assert.equal(out.reduce((a, b) => a + b, 0), 7);
});

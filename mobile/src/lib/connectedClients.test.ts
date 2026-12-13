import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectedCount, connectedTotal } from './connectedClients.ts';

test('an offline router has no connected clients, whatever the old cache says', () => {
  assert.equal(connectedCount({ mode: 'REMOTE', health: 'OFFLINE' }, 15, 13), 0);
  assert.equal(connectedCount({ mode: 'LOCAL', health: 'OFFLINE' }, null, 4), 0);
});

test('a remote online router prefers the live count over the lagging counter', () => {
  assert.equal(connectedCount({ mode: 'REMOTE', health: 'ONLINE' }, 15, 13), 15);
  assert.equal(connectedCount({ mode: 'REMOTE', health: 'ONLINE' }, null, 13), 13);
  assert.equal(connectedCount({ mode: 'REMOTE', health: 'UNKNOWN' }, 15, 13), 13);
});

test('a local router count is unknown away from its Wi-Fi', () => {
  assert.equal(connectedCount({ mode: 'LOCAL', health: 'ONLINE' }, null, 9), null);
});

test('the total is only given when every router is known', () => {
  assert.equal(connectedTotal([0, 15]), 15);
  assert.equal(connectedTotal([]), 0);
  assert.equal(connectedTotal([5, null]), null);
});

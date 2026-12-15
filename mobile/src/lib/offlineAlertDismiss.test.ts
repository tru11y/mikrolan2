import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dismissOfflineAlert, isOfflineAlertDismissed, parseDismissMap } from './offlineAlertDismiss.ts';

test('a closed alert stays closed for the same outage', () => {
  const map = dismissOfflineAlert({}, 'r1', '2026-12-13T08:29:00Z');
  assert.equal(isOfflineAlertDismissed(map, 'r1', '2026-12-13T08:29:00Z'), true);
  assert.equal(isOfflineAlertDismissed(map, 'r2', '2026-12-13T08:29:00Z'), false);
});

test('a new outage brings the alert back', () => {
  const map = dismissOfflineAlert({}, 'r1', '2026-12-13T08:29:00Z');
  assert.equal(isOfflineAlertDismissed(map, 'r1', '2026-12-14T10:00:00Z'), false);
});

test('a router that never answered can be dismissed too', () => {
  assert.equal(isOfflineAlertDismissed(dismissOfflineAlert({}, 'r1', null), 'r1', null), true);
});

test('corrupt storage reads as nothing dismissed', () => {
  assert.deepEqual(parseDismissMap('not json'), {});
  assert.deepEqual(parseDismissMap('[1]'), {});
  assert.deepEqual(parseDismissMap('{"r1":"x","r2":3}'), { r1: 'x' });
});

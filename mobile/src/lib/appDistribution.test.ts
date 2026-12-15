import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveDistribution } from './appDistribution.ts';

test('resolveDistribution : play seulement sur la valeur exacte', () => {
  assert.equal(resolveDistribution('play'), 'play');
  assert.equal(resolveDistribution(' play '), 'play');
});

test('resolveDistribution : tout le reste retombe sur direct', () => {
  assert.equal(resolveDistribution('direct'), 'direct');
  assert.equal(resolveDistribution(undefined), 'direct');
  assert.equal(resolveDistribution(''), 'direct');
  assert.equal(resolveDistribution('PLAY'), 'direct');
  assert.equal(resolveDistribution('store'), 'direct');
});

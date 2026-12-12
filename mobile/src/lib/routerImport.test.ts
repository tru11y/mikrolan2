//   node --test --experimental-strip-types src/lib/routerImport.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildImportMessage, chunk, mergePreviews, splitLanUsers } from './routerImport.ts';

const t = (key: string, opts?: Record<string, unknown>) =>
  opts?.count === undefined ? key : `${key}:${String(opts.count)}`;

const base = {
  totalOnRouter: 10,
  importable: 0,
  alreadyInMikrolan: 0,
  alreadyUsed: 0,
  disabled: 0,
  invalid: 0,
  byPlan: [],
  unmatchedProfiles: [],
};

test('liste les forfaits repris et rappelle que le routeur n’est pas modifié', () => {
  const msg = buildImportMessage(t, {
    ...base,
    importable: 5,
    byPlan: [{ planId: 'p', planName: '1 heure', profile: '1h', count: 5 }],
  });
  assert.ok(msg.startsWith('fichiers.importReady:5'));
  assert.ok(msg.includes('• 1 heure : 5'));
  assert.ok(msg.endsWith('fichiers.importReadOnly'));
});

test('rien à importer : explique les profils sans forfait et les tickets écartés', () => {
  const msg = buildImportMessage(t, {
    ...base,
    alreadyUsed: 4,
    alreadyInMikrolan: 2,
    unmatchedProfiles: [{ profile: 'vip', count: 4, reason: 'NO_PLAN' }],
  });
  assert.ok(msg.startsWith('fichiers.importNothing:10'));
  assert.ok(msg.includes('fichiers.importUnmatched\n• vip : 4'));
  assert.ok(msg.includes('fichiers.importSkippedKnown:2\nfichiers.importSkippedUsed:4'));
  assert.ok(!msg.includes('importSkippedDisabled'));
});

test('splitLanUsers ne garde que les tickets neufs et actifs', () => {
  const u = (name: string, uptime: string, disabled = false) => ({ mikrotikId: `*${name}`, name, password: name, profile: '1h', uptime, disabled });
  const out = splitLanUsers([u('a', '0s'), u('b', '00:00:00'), u('c', '5m2s'), u('d', '0s', true)]);
  assert.deepEqual(out.candidates.map((c) => c.name), ['a', 'b']);
  assert.equal(out.alreadyUsed, 1);
  assert.equal(out.disabled, 1);
  assert.deepEqual(Object.keys(out.candidates[0]).sort(), ['mikrotikId', 'name', 'password', 'profile']);
});

test('mergePreviews additionne les paquets et garde les compteurs lus sur le routeur', () => {
  const part = (count: number) => ({
    ...base,
    importable: count,
    alreadyInMikrolan: 1,
    byPlan: [{ planId: 'p', planName: '1 heure', profile: '1h', count }],
    unmatchedProfiles: [{ profile: 'vip', count: 2, reason: 'NO_PLAN' as const }],
  });
  const out = mergePreviews([part(3), part(4)], { totalOnRouter: 50, alreadyUsed: 9, disabled: 1 });
  assert.equal(out.importable, 7);
  assert.equal(out.alreadyInMikrolan, 2);
  assert.deepEqual(out.byPlan, [{ planId: 'p', planName: '1 heure', profile: '1h', count: 7 }]);
  assert.deepEqual(out.unmatchedProfiles, [{ profile: 'vip', count: 4, reason: 'NO_PLAN' }]);
  assert.deepEqual([out.totalOnRouter, out.alreadyUsed, out.disabled], [50, 9, 1]);
});

test('chunk découpe sans rien perdre', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

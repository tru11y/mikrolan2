// node --test --experimental-strip-types src/lib/routerSettingsSections.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRouterSettings, sectionOfSetting } from './routerSettingsSections.ts';

const FREE_IDS = ['lan_credentials', 'anti_tethering', 'dns_name', 'ip_bindings', 'users', 'ticket_template', 'reboot'];
const PRO_IDS = [
  'lan_credentials',
  'anti_tethering',
  'dns_name',
  'ip_bindings',
  'users',
  'ticket_template',
  'webfig',
  'ssh',
  'winbox',
  'reboot',
];

const items = (ids: string[]) => ids.map((id) => ({ id }));

test('le redémarrage est seul en zone sensible', () => {
  assert.equal(sectionOfSetting('reboot'), 'sensitive');
  assert.equal(sectionOfSetting('ticket_template'), 'hotspot');
  assert.equal(sectionOfSetting('winbox'), 'remote');
});

test('une entrée inconnue ne tombe jamais en zone sensible', () => {
  assert.equal(sectionOfSetting('entree_future'), 'hotspot');
});

test('sans accès distant, la section technique disparaît', () => {
  const sections = groupRouterSettings(items(FREE_IDS));
  assert.deepEqual(
    sections.map((s) => s.key),
    ['hotspot', 'sensitive'],
  );
  assert.equal(sections[0].items.length, 6);
  assert.deepEqual(
    sections[1].items.map((i) => i.id),
    ['reboot'],
  );
});

test('avec accès distant, les trois sections sont dans l’ordre et gardent tout', () => {
  const sections = groupRouterSettings(items(PRO_IDS));
  assert.deepEqual(
    sections.map((s) => s.key),
    ['hotspot', 'remote', 'sensitive'],
  );
  assert.deepEqual(sections.flatMap((s) => s.items.map((i) => i.id)).sort(), [...PRO_IDS].sort());
  assert.deepEqual(
    sections[1].items.map((i) => i.id),
    ['webfig', 'ssh', 'winbox'],
  );
});

test('l’ordre d’origine est conservé dans chaque section', () => {
  const sections = groupRouterSettings(items(['users', 'dns_name', 'webfig', 'ssh']));
  assert.deepEqual(
    sections[0].items.map((i) => i.id),
    ['users', 'dns_name'],
  );
});

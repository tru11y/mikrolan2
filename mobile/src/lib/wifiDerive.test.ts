import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveWifiInfo } from './wifiDerive.ts';

test('/24 : passerelle = .1 du sous-réseau', () => {
  assert.deepEqual(deriveWifiInfo('192.168.88.37', '255.255.255.0'), {
    ipAddress: '192.168.88.37',
    gateway: '192.168.88.1',
    netmask: '255.255.255.0',
  });
});

test('/22 : première adresse du réseau élargi, pas du /24 du téléphone', () => {
  assert.equal(deriveWifiInfo('10.5.2.200', '255.255.252.0')?.gateway, '10.5.0.1');
});

test('adresses hautes (bit de poids fort) sans débordement signé', () => {
  assert.equal(deriveWifiInfo('192.168.1.254', '255.255.255.0')?.gateway, '192.168.1.1');
  assert.equal(deriveWifiInfo('172.16.200.9', '255.255.0.0')?.gateway, '172.16.0.1');
});

test('masque absent ou invalide : repli /24', () => {
  assert.equal(deriveWifiInfo('192.168.10.20', null)?.netmask, '255.255.255.0');
  assert.equal(deriveWifiInfo('192.168.10.20', 'abc')?.gateway, '192.168.10.1');
  assert.equal(deriveWifiInfo('192.168.10.20', '0.0.0.0')?.gateway, '192.168.10.1');
});

test('IP absente ou invalide : null', () => {
  assert.equal(deriveWifiInfo(null, '255.255.255.0'), null);
  assert.equal(deriveWifiInfo('0.0.0.0', '255.255.255.0'), null);
  assert.equal(deriveWifiInfo('300.1.1.1', '255.255.255.0'), null);
  assert.equal(deriveWifiInfo('fe80::1', '255.255.255.0'), null);
});

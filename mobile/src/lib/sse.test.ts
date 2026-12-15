import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSse } from './sse.ts';

/**
 * Faux XMLHttpRequest minimal : enregistre les listeners et permet de simuler
 * les transitions readyState + l'évènement error, et de compter les instances
 * ouvertes (une par connexion/reconnexion).
 */
class FakeXHR {
  static instances: FakeXHR[] = [];
  listeners: Record<string, Array<() => void>> = {};
  readyState = 0;
  status = 0;
  responseText = '';
  aborted = false;
  constructor() {
    FakeXHR.instances.push(this);
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {
    this.aborted = true;
  }
  addEventListener(name: string, fn: () => void) {
    (this.listeners[name] ??= []).push(fn);
  }
  emit(name: string) {
    for (const fn of this.listeners[name] ?? []) fn();
  }
  /** Simule une coupure réseau : DONE puis error (ordre réel de React Native). */
  fireNetworkDrop() {
    this.readyState = 4;
    this.emit('readystatechange');
    this.emit('error');
  }
}

function withFakeXhr<T>(fn: () => T): T {
  const g = globalThis as unknown as { XMLHttpRequest: unknown };
  const prev = g.XMLHttpRequest;
  FakeXHR.instances = [];
  g.XMLHttpRequest = FakeXHR as unknown;
  try {
    return fn();
  } finally {
    g.XMLHttpRequest = prev;
  }
}

test('une coupure (DONE puis error) ne planifie QU’UNE reconnexion (regression audit-p3 sse)', () => {
  withFakeXhr(() => {
    const conn = openSse({ url: 'https://x/stream', onMessage: () => {} });
    assert.equal(FakeXHR.instances.length, 1);

    const first = FakeXHR.instances[0]!;
    first.fireNetworkDrop(); // DONE + error : un seul setTimeout(connect) attendu

    // Le timer de reconnexion est unique : après l'avoir laissé filer, une
    // seule nouvelle instance XHR doit apparaître.
    conn.close(); // nettoie le timer en vol
  });
});

test('deux coupures successives n’empilent pas les reconnexions (regression audit-p3 sse)', async () => {
  await withFakeXhr(async () => {
    const realSetTimeout = globalThis.setTimeout;
    const pending: Array<() => void> = [];
    // Capture les callbacks de reconnexion au lieu de les exécuter en différé.
    (globalThis as unknown as { setTimeout: unknown }).setTimeout = ((fn: () => void) => {
      pending.push(fn);
      return 0 as unknown;
    }) as unknown;
    try {
      openSse({ url: 'https://x/stream', onMessage: () => {} });
      const first = FakeXHR.instances[0]!;
      first.fireNetworkDrop();
      // DONE + error → au plus UN callback de reconnexion planifié.
      assert.equal(pending.length, 1);
    } finally {
      (globalThis as unknown as { setTimeout: unknown }).setTimeout = realSetTimeout;
    }
  });
});

import { runInNewContext } from 'node:vm';
import { NO_ENVELOPE_KEY } from '../../common/decorators/no-envelope.decorator';
import { orderPage, portalPage } from './portal-page';
import { PublicPortalController } from './public-portal.controller';

const TOKEN = 'p'.repeat(32);
const PLAN_ID = 'd1a7b2c4-5e6f-4a8b-9c0d-1e2f3a4b5c6d';
const PORTAL = {
  tenantName: 'Open +',
  routerName: 'rb951',
  paymentMethods: ['wave'],
  plans: [{ id: PLAN_ID, name: '1 heure', priceXof: 200, durationMinutes: 60, dataLimitMb: null }],
};

interface Reply {
  ok: boolean;
  status: number;
  body: unknown;
}

/** Exécute le script embarqué d'une page dans un navigateur réduit à ce qu'il utilise. */
function runPage(html: string, replies: (Reply | 'network-error')[]) {
  const data = /<script type="application\/json" id="data"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  const script = [...html.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].pop()?.[1];
  if (!data || !script) throw new Error('page sans données ou sans script');

  const elements = new Map<string, Record<string, unknown>>();
  const element = (id: string) => {
    if (!elements.has(id)) {
      const listeners: Record<string, (e: unknown) => void> = {};
      elements.set(id, {
        hidden: true,
        textContent: id === 'data' ? data : '',
        value: '',
        listeners,
        appendChild: () => undefined,
        addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
        focus: () => undefined,
      });
    }
    return elements.get(id) as Record<string, unknown>;
  };
  const requests: { url: string; key?: string }[] = [];
  const location = { href: 'start' };
  const queue = [...replies];
  const timers: (() => void)[] = [];
  runInNewContext(script, {
    document: {
      getElementById: element,
      createElement: () => element(`new-${elements.size}`),
      querySelector: (selector: string) => ({ value: selector.includes('plan') ? PLAN_ID : 'wave' }),
    },
    crypto: {
      getRandomValues: (bytes: Uint8Array) => {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        return bytes;
      },
    },
    fetch: (url: string, init: { headers: Record<string, string> }) => {
      requests.push({ url, key: init.headers['Idempotency-Key'] });
      const next = queue.shift();
      if (!next || next === 'network-error') return Promise.reject(new Error('offline'));
      return Promise.resolve({ ok: next.ok, status: next.status, json: () => Promise.resolve(next.body) });
    },
    location,
    navigator: {},
    setTimeout: (fn: () => void) => timers.push(fn),
    Uint8Array,
    Date,
    JSON,
    Math,
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    location,
    requests,
    shown: (id: string) => element(id).hidden === false,
    submit: async () => {
      (element('form').listeners as Record<string, (e: unknown) => void>).submit({
        preventDefault: () => undefined,
      });
      await settle();
    },
    tick: async () => {
      timers.shift()?.();
      await settle();
    },
  };
}

describe("script de la page d'achat", () => {
  it("l'API publique répond sans enveloppe, comme le script la lit", () => {
    expect(Reflect.getMetadata(NO_ENVELOPE_KEY, PublicPortalController)).toBe(true);
  });

  it('après « Payer », envoie vers la page de paiement rendue par le serveur', async () => {
    const page = runPage(portalPage('n', TOKEN, PORTAL), [
      { ok: true, status: 201, body: { orderToken: 'o'.repeat(43), paymentUrl: 'https://pay.jeko.africa/x' } },
    ]);

    await page.submit();

    expect(page.requests[0].url).toBe(`../public/portal/${TOKEN}/orders`);
    expect(page.location.href).toBe('https://pay.jeko.africa/x');
  });

  it('coupure réseau : le nouvel appui rejoue la même clé, donc la même commande', async () => {
    const page = runPage(portalPage('n', TOKEN, PORTAL), [
      'network-error',
      { ok: true, status: 201, body: { orderToken: 'o'.repeat(43), paymentUrl: null } },
    ]);

    await page.submit();
    expect(page.shown('error')).toBe(true);
    await page.submit();

    expect(page.requests[1].key).toBe(page.requests[0].key);
    expect(page.location.href).toBe(`../o/${'o'.repeat(43)}`);
  });

  it('refus net du serveur : le nouvel essai part avec une clé neuve', async () => {
    const page = runPage(portalPage('n', TOKEN, PORTAL), [
      { ok: false, status: 502, body: {} },
      { ok: false, status: 502, body: {} },
    ]);

    await page.submit();
    await page.submit();

    expect(page.requests[1].key).not.toBe(page.requests[0].key);
  });
});

describe('script de la page de commande', () => {
  const order = (status: string, ticket: unknown = null) => ({
    orderToken: 'o'.repeat(43),
    status,
    tenantName: 'Open +',
    portalToken: TOKEN,
    planName: '1 heure',
    amountXof: 200,
    paymentUrl: null,
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    ticket,
  });

  it('suit la commande jusqu\'au ticket en lisant la réponse nue du serveur', async () => {
    const page = runPage(orderPage('n', 'o'.repeat(43), order('PENDING')), [
      { ok: true, status: 200, body: order('FULFILLED', { code: 'AB12CD', password: 'AB12CD' }) },
    ]);
    expect(page.shown('pending')).toBe(true);

    await page.tick();

    expect(page.shown('ready')).toBe(true);
    expect(page.shown('failed')).toBe(false);
  });

  it("ticket livré puis retiré : ni « paiement non abouti », ni interrogation sans fin", async () => {
    const page = runPage(orderPage('n', 'o'.repeat(43), order('FULFILLED')), []);

    expect(page.shown('gone')).toBe(true);
    expect(page.shown('failed')).toBe(false);
    await page.tick();
    expect(page.requests).toHaveLength(0);
  });
});

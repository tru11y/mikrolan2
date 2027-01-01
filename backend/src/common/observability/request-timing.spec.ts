import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import fastify, { type FastifyInstance } from 'fastify';
import { registerRequestTiming, type RequestTiming } from './request-timing';

describe('registerRequestTiming', () => {
  let app: FastifyInstance;
  let timing: RequestTiming;
  let release: () => void;
  let lines: string[];

  beforeEach(async () => {
    lines = [];
    app = fastify();
    timing = registerRequestTiming(app, (line) => lines.push(line));
    app.get('/api/analytics/overview', async () => ({}));
    app.get('/api/portal/:code', async () => ({}));
    app.get('/api/boom', async (_req, reply) => reply.code(500).send({}));
    const slow = async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return {};
    };
    app.get('/api/analytics/routers/:routerId', slow);
    app.post('/api/vouchers', slow);
    app.get('/api/events/stream', slow);
    await app.ready();
  });

  afterEach(async () => {
    release?.();
    timing.stop();
    await app.close();
  });

  it('trace le début et la fin des rapports avec la période demandée', async () => {
    await app.inject('/api/analytics/overview?period=custom&from=2026-12-01T00:00:00.000Z&token=secret');

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^start GET \/api\/analytics\/overview period=custom from=2026-12-01T00:00:00\.000Z id=req-\w+ rssMb=\d+$/);
    expect(lines[1]).toMatch(/^end .* status=200 durationMs=\d+ rssMb=\d+->\d+$/);
    expect(lines.join()).not.toContain('secret');
  });

  it('ignore les routes rapides hors rapports', async () => {
    await app.inject('/api/portal/ABC123');

    expect(lines).toEqual([]);
  });

  it('trace une erreur serveur sans les valeurs de l’URL', async () => {
    await app.inject('/api/boom?code=ABC123');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('end GET /api/boom id=req-1 status=500');
    expect(lines[0]).not.toContain('ABC123');
  });

  const until = async (condition: () => boolean): Promise<void> => {
    while (!condition()) await new Promise((resolve) => setTimeout(resolve, 10));
  };

  const open = async (method: string, path: string, body?: string) => {
    if (!app.server.listening) await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const headers = body ? { 'content-type': 'application/json', 'content-length': body.length } : {};
    const client = request({ host: '127.0.0.1', port, method, path, headers, agent: false });
    client.on('error', () => undefined);
    client.end(body);
    return client;
  };

  it.each([
    ['POST', '/api/vouchers', '{"count":1}'],
    ['GET', '/api/analytics/routers/r-1', undefined],
  ])('%s coupé : signalé abandonné, gardé tant que le serveur travaille, puis retiré', async (method, path, body) => {
    release = undefined as unknown as () => void;
    const client = await open(method, path, body);
    await until(() => release !== undefined);
    client.destroy();

    await until(() => lines.some((line) => line.includes('status=aborted')));
    expect(timing.running()).toEqual([expect.stringContaining('abandonnée')]);

    release();
    await until(() => timing.running().length === 0);
    expect(lines.filter((line) => line.startsWith('end '))).toHaveLength(1);
  });

  it('ne suit pas les flux SSE', async () => {
    release = undefined as unknown as () => void;
    const client = await open('GET', '/api/events/stream');
    await until(() => release !== undefined);

    expect(timing.running()).toEqual([]);
    client.destroy();
  });

  it('indique le routeur du détail et liste les rapports en premier', async () => {
    release = undefined as unknown as () => void;
    const other = await open('POST', '/api/vouchers', '{}');
    await until(() => timing.running().length === 1);
    const report = await open('GET', '/api/analytics/routers/r-1');
    await until(() => timing.running().length === 2);

    expect(timing.running()[0]).toMatch(/^GET \/api\/analytics\/routers\/:routerId routerId=r-1 id=req-\w+/);
    other.destroy();
    report.destroy();
  });
});

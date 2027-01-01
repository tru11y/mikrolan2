import fastify, { type FastifyInstance } from 'fastify';
import { registerRequestTiming } from './request-timing';

describe('registerRequestTiming', () => {
  let app: FastifyInstance;
  let stop: () => void;
  let lines: string[];

  beforeEach(async () => {
    lines = [];
    app = fastify();
    stop = registerRequestTiming(app, (line) => lines.push(line));
    app.get('/api/analytics/overview', async () => ({}));
    app.get('/api/portal/:code', async () => ({}));
    app.get('/api/boom', async (_req, reply) => reply.code(500).send({}));
    await app.ready();
  });

  afterEach(async () => {
    stop();
    await app.close();
  });

  it('trace le début et la fin des rapports avec la période demandée', async () => {
    await app.inject('/api/analytics/overview?period=custom&from=2026-12-01T00:00:00.000Z&token=secret');

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^start GET \/api\/analytics\/overview period=custom from=2026-12-01T00:00:00\.000Z rssMb=\d+$/);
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
    expect(lines[0]).toContain('end GET /api/boom status=500');
    expect(lines[0]).not.toContain('ABC123');
  });
});

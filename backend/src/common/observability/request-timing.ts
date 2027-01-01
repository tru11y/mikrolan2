import { readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const TRACED_PREFIXES = ['/api/analytics', '/api/metrics'];
const LOGGED_QUERY_KEYS = ['period', 'from', 'to', 'routerId'];
// Flux SSE : ouverts des heures, ils masqueraient les requêtes réellement en cours.
const STREAMING_ROUTE = /\/(events\/stream|events\/platform|live-events)\/?$/;
const SAFE_QUERY_VALUE = /^[\w:.-]{1,40}$/;
export const SLOW_REQUEST_MS = 2000;
const MEMORY_SAMPLE_MS = 15_000;
const MEMORY_LOG_DELTA_MB = 50;
const MEMORY_LOG_EVERY_SAMPLES = 20;

interface InFlight {
  label: string;
  startedAt: number;
  rssMbAtStart: number;
  /** Client parti, traitement serveur peut-être encore en cours. */
  aborted: boolean;
}

export interface RequestTiming {
  running: () => string[];
  stop: () => void;
}

type Log = (message: string) => void;

const toMb = (bytes: number): number => Math.round(bytes / 1_048_576);
const rssMb = (): number => toMb(process.memoryUsage.rss());

async function swapMb(): Promise<number | null> {
  try {
    const status = await readFile('/proc/self/status', 'utf8');
    const kb = /^VmSwap:\s+(\d+)/m.exec(status)?.[1];
    return kb ? Math.round(Number(kb) / 1024) : null;
  } catch {
    return null;
  }
}

/** Route déclarée (`/api/x/:id`), jamais l'URL brute : elle peut porter un code ou un jeton. */
function describe(req: FastifyRequest): string {
  const route = req.routeOptions.url ?? 'unmatched';
  const values = { ...(req.query as object), ...(req.params as object) } as Record<string, unknown>;
  const params = LOGGED_QUERY_KEYS.flatMap((key) => {
    const value = values[key];
    return typeof value === 'string' && SAFE_QUERY_VALUE.test(value) ? [`${key}=${value}`] : [];
  });
  return [`${req.method} ${route}`, ...params, `id=${req.id}`].join(' ');
}

export function registerRequestTiming(fastify: FastifyInstance, log: Log): RequestTiming {
  const inFlight = new Map<FastifyRequest, InFlight>();
  const isTraced = (label: string): boolean =>
    TRACED_PREFIXES.some((prefix) => label.split(' ')[1]?.startsWith(prefix));

  const report = (entry: InFlight, outcome: string, failed: boolean): void => {
    const durationMs = Date.now() - entry.startedAt;
    if (!failed && durationMs < SLOW_REQUEST_MS && !isTraced(entry.label)) return;
    log(`end ${entry.label} ${outcome} durationMs=${durationMs} rssMb=${entry.rssMbAtStart}->${rssMb()}`);
  };

  const running = (): string[] =>
    [...inFlight.values()]
      .sort((a, b) => Number(isTraced(b.label)) - Number(isTraced(a.label)))
      .map((e) => `${e.label} (${Date.now() - e.startedAt}ms${e.aborted ? ', abandonnée' : ''})`);

  fastify.addHook('onRequest', (req: FastifyRequest, reply: FastifyReply, done) => {
    if (STREAMING_ROUTE.test(req.routeOptions.url ?? '')) return done();
    const entry = { label: describe(req), startedAt: Date.now(), rssMbAtStart: rssMb(), aborted: false };
    inFlight.set(req, entry);
    // Tracé dès l'entrée : une requête qui fige le process n'atteint jamais `onResponse`.
    if (isTraced(entry.label)) log(`start ${entry.label} rssMb=${entry.rssMbAtStart}`);
    // `onRequestAbort` ne se déclenche plus une fois le corps lu : seule la fermeture est fiable.
    reply.raw.once('close', () => {
      if (reply.raw.writableFinished || !inFlight.has(req)) return;
      entry.aborted = true;
      report(entry, 'status=aborted', true);
    });
    done();
  });
  // Le traitement d'une requête abandonnée se termine ici : aucun `onResponse` ne suivra.
  fastify.addHook('onSend', (req, _reply, payload, done) => {
    if (inFlight.get(req)?.aborted) inFlight.delete(req);
    done(null, payload);
  });
  fastify.addHook('onResponse', (req, reply, done) => {
    const entry = inFlight.get(req);
    inFlight.delete(req);
    if (entry && !entry.aborted) report(entry, `status=${reply.statusCode}`, reply.statusCode >= 500);
    done();
  });

  let lastTotalMb = 0;
  let samples = 0;
  const sample = async (): Promise<void> => {
    const { rss, heapUsed, external } = process.memoryUsage();
    const swap = await swapMb();
    const totalMb = toMb(rss) + (swap ?? 0);
    samples += 1;
    if (Math.abs(totalMb - lastTotalMb) < MEMORY_LOG_DELTA_MB && samples % MEMORY_LOG_EVERY_SAMPLES !== 0) return;
    lastTotalMb = totalMb;
    const current = running();
    log(
      `memory rssMb=${toMb(rss)} swapMb=${swap ?? 'n/a'} heapMb=${toMb(heapUsed)} externalMb=${toMb(external)} inFlight=${current.length}${current.length ? ` [${current.slice(0, 10).join('; ')}]` : ''}`,
    );
  };
  const timer = setInterval(() => void sample(), MEMORY_SAMPLE_MS);
  timer.unref();

  return { running, stop: () => clearInterval(timer) };
}

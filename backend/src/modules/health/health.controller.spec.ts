import type {
  HealthCheckService,
  HealthIndicatorResult,
  HealthIndicatorService,
  PrismaHealthIndicator,
} from '@nestjs/terminus';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import type { PrismaService } from '../../prisma/prisma.service';
import { HealthController } from './health.controller';

// Mime la chaîne HealthIndicatorService.check(key).attempt(fn).withTimeout(ms) :
// exécute réellement fn sous un timeout → résultat up, ou down si fn jette /
// dépasse le délai.
function makeHealthIndicator(): { check: jest.Mock } {
  const session = (key: string) => ({
    attempt(fn: (o: { signal: AbortSignal }) => Promise<unknown> | unknown) {
      let timeoutMs: number | undefined;
      const builder = {
        withTimeout(ms: number) {
          timeoutMs = ms;
          return builder;
        },
        then<T>(
          onF: (r: HealthIndicatorResult) => T,
          onR?: (e: unknown) => T,
        ) {
          const run = (async (): Promise<HealthIndicatorResult> => {
            try {
              const call = Promise.resolve(
                fn({ signal: new AbortController().signal }),
              );
              const data =
                timeoutMs === undefined
                  ? await call
                  : await Promise.race([
                      call,
                      new Promise((_, reject) => {
                        const t = setTimeout(
                          () => reject(new Error('timeout')),
                          timeoutMs,
                        );
                        t.unref();
                      }),
                    ]);
              return {
                [key]: { status: 'up', ...((data as object) ?? {}) },
              } as HealthIndicatorResult;
            } catch {
              return {
                [key]: { status: 'down' },
              } as HealthIndicatorResult;
            }
          })();
          return run.then(onF, onR);
        },
      };
      return builder;
    },
  });
  return { check: jest.fn((key: string) => session(key)) };
}

describe('HealthController', () => {
  let controller: HealthController;
  let health: { check: jest.Mock };
  let healthIndicator: { check: jest.Mock };
  let prismaIndicator: { pingCheck: jest.Mock };
  let prisma: PrismaService;
  let redis: { ping: jest.Mock };
  let queue: { getJobCounts: jest.Mock };

  beforeEach(() => {
    // check() exécute réellement les indicateurs passés, comme Terminus :
    // un indicateur down → agrégat error (503) ; un indicateur qui jette → rejet.
    health = {
      check: jest.fn(
        async (indicators: Array<() => Promise<HealthIndicatorResult>>) => {
          const details: Record<string, { status: string }> = {};
          for (const indicator of indicators) {
            Object.assign(details, await indicator());
          }
          const down = Object.values(details).some((d) => d.status === 'down');
          return {
            status: down ? 'error' : 'ok',
            info: details,
            error: {},
            details,
          };
        },
      ),
    };
    healthIndicator = makeHealthIndicator();
    prismaIndicator = {
      pingCheck: jest.fn(async () => ({ database: { status: 'up' } })),
    };
    prisma = {} as PrismaService;
    redis = { ping: jest.fn().mockResolvedValue('PONG') };
    queue = {
      getJobCounts: jest
        .fn()
        .mockResolvedValue({ waiting: 2, active: 1, delayed: 0 }),
    };

    controller = new HealthController(
      health as unknown as HealthCheckService,
      healthIndicator as unknown as HealthIndicatorService,
      prismaIndicator as unknown as PrismaHealthIndicator,
      prisma,
      redis as unknown as Redis,
      queue as unknown as Queue,
    );
  });

  describe('liveness', () => {
    it('retourne ok sans toucher aucune dépendance', () => {
      expect(controller.live()).toEqual({ status: 'ok' });
      expect(prismaIndicator.pingCheck).not.toHaveBeenCalled();
      expect(health.check).not.toHaveBeenCalled();
      expect(redis.ping).not.toHaveBeenCalled();
      expect(queue.getJobCounts).not.toHaveBeenCalled();
    });
  });

  describe('readiness', () => {
    it('est vert quand DB, Redis et la file répondent', async () => {
      const result = await controller.ready();
      expect(result.status).toBe('ok');
      expect(prismaIndicator.pingCheck).toHaveBeenCalledWith('database', prisma);
      expect(redis.ping).toHaveBeenCalled();
      expect(queue.getJobCounts).toHaveBeenCalled();
      expect(result.details.queue).toMatchObject({ status: 'up', depth: 3 });
    });

    it('échoue quand le check DB jette', async () => {
      prismaIndicator.pingCheck.mockRejectedValueOnce(
        new Error('database unreachable'),
      );
      await expect(controller.ready()).rejects.toThrow('database unreachable');
    });

    it('est rouge quand le ping Redis dépasse le timeout', async () => {
      redis.ping.mockImplementationOnce(
        () => new Promise(() => undefined), // ne résout jamais → timeout → down
      );
      const result = await controller.ready();
      expect(result.status).toBe('error');
      expect(result.details.redis).toMatchObject({ status: 'down' });
    });

    it('est rouge quand la file de notifications est injoignable', async () => {
      queue.getJobCounts.mockRejectedValueOnce(new Error('connection refused'));
      const result = await controller.ready();
      expect(result.status).toBe('error');
      expect(result.details.queue).toMatchObject({ status: 'down' });
    });
  });
});

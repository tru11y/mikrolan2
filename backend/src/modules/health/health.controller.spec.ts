import type {
  HealthCheckService,
  PrismaHealthIndicator,
} from '@nestjs/terminus';
import type Redis from 'ioredis';
import type { PrismaService } from '../../prisma/prisma.service';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let controller: HealthController;
  let health: { check: jest.Mock };
  let prismaIndicator: { pingCheck: jest.Mock };
  let prisma: PrismaService;
  let redis: Redis;

  beforeEach(() => {
    // check() exécute réellement les indicateurs passés, comme Terminus :
    // succès → agrégat up ; un indicateur qui jette → HealthCheckError.
    health = {
      check: jest.fn(async (indicators: Array<() => Promise<unknown>>) => {
        const details: Record<string, unknown> = {};
        for (const indicator of indicators) {
          Object.assign(details as object, await indicator());
        }
        return { status: 'ok', info: details, error: {}, details };
      }),
    };
    prismaIndicator = {
      pingCheck: jest.fn(async () => ({ database: { status: 'up' } })),
    };
    prisma = {} as PrismaService;
    redis = {} as Redis;

    controller = new HealthController(
      health as unknown as HealthCheckService,
      prismaIndicator as unknown as PrismaHealthIndicator,
      prisma,
      redis,
    );
  });

  describe('liveness', () => {
    it('retourne ok sans toucher la DB', () => {
      expect(controller.live()).toEqual({ status: 'ok' });
      expect(prismaIndicator.pingCheck).not.toHaveBeenCalled();
      expect(health.check).not.toHaveBeenCalled();
    });
  });

  describe('readiness', () => {
    it('est vert quand la DB répond', async () => {
      await expect(controller.ready()).resolves.toMatchObject({
        status: 'ok',
      });
      expect(prismaIndicator.pingCheck).toHaveBeenCalledWith('database', prisma);
    });

    it('échoue quand le check DB jette', async () => {
      const dbError = new Error('database unreachable');
      prismaIndicator.pingCheck.mockRejectedValueOnce(dbError);
      await expect(controller.ready()).rejects.toThrow('database unreachable');
    });
  });
});

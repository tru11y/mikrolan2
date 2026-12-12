import { Controller, Get, Inject } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorResult,
  HealthIndicatorService,
  PrismaHealthIndicator,
} from '@nestjs/terminus';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../../common/decorators/public.decorator';
import { REDIS_CLIENT } from '../../common/redis/redis.module';

// Toute dépendance externe interrogée par le health check est bornée : une
// connexion bloquée doit faire basculer l'indicateur en down rapidement, pas
// faire traîner la requête.
const DEPENDENCY_TIMEOUT_MS = 2000;

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly healthIndicator: HealthIndicatorService,
    private readonly prismaIndicator: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @InjectQueue('notifications') private readonly notificationsQueue: Queue,
  ) {}

  @Get()
  @HealthCheck()
  check() {
    return this.health.check([
      () => this.prismaIndicator.pingCheck('database', this.prisma),
      () => this.redisCheck(),
    ]);
  }

  // Liveness : le process répond. Aucune dépendance externe → reste vert même
  // si la DB est momentanément injoignable (sinon l'orchestrateur tuerait un
  // process sain lors d'un simple hoquet Postgres).
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Readiness : prêt à recevoir du trafic. Rouge (503) si une dépendance de
  // service (DB, Redis, file de notifications) est injoignable, pour que le
  // load balancer cesse d'y router des requêtes.
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.prismaIndicator.pingCheck('database', this.prisma),
      () => this.redisCheck(),
      () => this.queueCheck(),
    ]);
  }

  private async redisCheck(): Promise<HealthIndicatorResult> {
    return this.healthIndicator
      .check('redis')
      .attempt(async () => {
        await this.redis.ping();
      })
      .withTimeout(DEPENDENCY_TIMEOUT_MS);
  }

  private async queueCheck(): Promise<HealthIndicatorResult> {
    return this.healthIndicator
      .check('queue')
      .attempt(async () => {
        const counts = await this.notificationsQueue.getJobCounts();
        return {
          depth:
            (counts.waiting ?? 0) +
            (counts.active ?? 0) +
            (counts.delayed ?? 0),
        };
      })
      .withTimeout(DEPENDENCY_TIMEOUT_MS);
  }
}

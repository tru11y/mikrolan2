import { Controller, Get, Inject } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  PrismaHealthIndicator,
} from '@nestjs/terminus';
import Redis from 'ioredis';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../../common/decorators/public.decorator';
import { REDIS_CLIENT } from '../../common/redis/redis.module';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prismaIndicator: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Get()
  @HealthCheck()
  check() {
    return this.health.check([
      () => this.prismaIndicator.pingCheck('database', this.prisma),
      async () => {
        try {
          await this.redis.ping();
          return { redis: { status: 'up' as const } };
        } catch {
          return { redis: { status: 'down' as const } };
        }
      },
    ]);
  }

  // Liveness : le process répond. Aucune dépendance externe → reste vert même
  // si la DB est momentanément injoignable (sinon l'orchestrateur tuerait un
  // process sain lors d'un simple hoquet Postgres).
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Readiness : prêt à recevoir du trafic. Rouge (503) si la DB est injoignable
  // pour que le load balancer cesse d'y router des requêtes.
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.prismaIndicator.pingCheck('database', this.prisma),
    ]);
  }
}

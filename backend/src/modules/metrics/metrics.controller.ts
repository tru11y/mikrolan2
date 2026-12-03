import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { Controller, Get, Query } from '@nestjs/common';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { MetricsService } from './metrics.service';
import {
  clientsQuerySchema,
  metricsQuerySchema,
  type ClientsQueryDto,
  type MetricsQueryDto,
} from './dto/metrics.schemas';

@Roles(UserRole.MEMBER)
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get('summary')
  summary(
    @Query(new ZodValidationPipe(metricsQuerySchema)) query: MetricsQueryDto,
  ) {
    return this.metrics.summary(query);
  }

  @Get('clients')
  clients(
    @Query(new ZodValidationPipe(clientsQuerySchema)) query: ClientsQueryDto,
  ) {
    return this.metrics.recentClients(query);
  }

  // Santé opérationnelle des chemins critiques (RADIUS, paiements, tunnel).
  // Réservé ADMIN+ : le @Roles au niveau méthode prime sur le MEMBER de la
  // classe (RolesGuard.getAllAndOverride([handler, class])).
  @Roles(UserRole.ADMIN)
  @Get('health')
  health() {
    return this.metrics.health();
  }
}

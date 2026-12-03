import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AuditAction } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EventLogService } from '../events/event-log.service';
import { TenantPurgeService } from '../tenant/tenant-purge.service';
import type { TenantPurgeSummary } from './admin.service';

/**
 * Exécute les suppressions planifiées (grace period) dont l'échéance est
 * atteinte. Quotidien : la grace period se compte en jours, une latence de
 * quelques heures est sans conséquence.
 *
 * L'audit est tracé sur `purgeScheduledByTenantId` (le tenant super-admin qui a
 * programmé la suppression, qui survit à la purge). Chaque tenant est traité
 * indépendamment : un échec n'interrompt pas les suivants.
 */
@Injectable()
export class PurgeScheduleCron {
  private readonly logger = new Logger(PurgeScheduleCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPurge: TenantPurgeService,
    private readonly eventLog: EventLogService,
  ) {}

  @Cron('0 4 * * *')
  async runScheduledPurges(): Promise<void> {
    const due = await this.prisma.tenant.findMany({
      where: { purgeScheduledAt: { not: null, lte: new Date() } },
      select: { id: true, slug: true, purgeScheduledByTenantId: true },
    });

    for (const tenant of due) {
      try {
        const summary = (await this.tenantPurge.purgeTenant(tenant.id)) as unknown as
          | TenantPurgeSummary
          | undefined;
        await this.eventLog.success(
          AuditAction.DELETE,
          'Tenant',
          tenant.id,
          {
            slug: tenant.slug,
            counts: summary?.counts ?? {},
            exportPath: summary?.exportPath ?? null,
            viaSchedule: true,
          },
          { tenantId: tenant.purgeScheduledByTenantId ?? undefined, userId: 'system-purge' },
        );
        this.logger.log(`Scheduled purge executed tenant=${tenant.id}`);
      } catch (err) {
        this.logger.error(
          `Scheduled purge failed tenant=${tenant.id}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
  }
}

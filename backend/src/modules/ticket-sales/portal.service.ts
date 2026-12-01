import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditAction } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import type { AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { EventLogService } from '../events/event-log.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';

export interface PortalStatus {
  enabled: boolean;
  /** Lien à placer sur la page de login du hotspot ; null si fermé ou portail non configuré. */
  portalUrl: string | null;
}

/** Ouverture et fermeture du portail de vente d'un routeur, côté tenant. */
@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly subscriptions: SubscriptionsService,
    private readonly eventLog: EventLogService,
  ) {}

  async status(tenantId: string, routerId: string): Promise<PortalStatus> {
    return this.toStatus((await this.findRouter(tenantId, routerId)).portalToken);
  }

  /** Idempotent : rouvrir un portail déjà ouvert rend le même lien. */
  async enable(tenantId: string, actorId: string, routerId: string): Promise<PortalStatus> {
    await this.subscriptions.assertOnlineTicketSales(tenantId);
    const router = await this.findRouter(tenantId, routerId);
    if (router.portalToken) return this.toStatus(router.portalToken);

    const portalToken = randomBytes(24).toString('base64url');
    await this.prisma.router.updateMany({
      where: { id: routerId, tenantId, portalToken: null },
      data: { portalToken },
    });
    await this.eventLog.success(
      AuditAction.ACTIVATE,
      'Router',
      routerId,
      { feature: 'ticket-portal' },
      { tenantId, userId: actorId },
    );
    // Relu : une activation concurrente a pu poser son propre jeton.
    return this.toStatus((await this.findRouter(tenantId, routerId)).portalToken);
  }

  /** Le lien cesse de répondre aussitôt ; les commandes déjà payées restent consultables. */
  async disable(tenantId: string, actorId: string, routerId: string): Promise<void> {
    await this.findRouter(tenantId, routerId);
    await this.prisma.router.updateMany({
      where: { id: routerId, tenantId },
      data: { portalToken: null },
    });
    await this.eventLog.success(
      AuditAction.REVOKE,
      'Router',
      routerId,
      { feature: 'ticket-portal' },
      { tenantId, userId: actorId },
    );
  }

  private async findRouter(tenantId: string, routerId: string) {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, tenantId, deletedAt: null },
      select: { portalToken: true },
    });
    if (!router) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.ROUTER_NOT_FOUND,
        'Routeur introuvable.',
      );
    }
    return router;
  }

  private toStatus(portalToken: string | null): PortalStatus {
    const baseUrl: string = this.config.get('PORTAL_BASE_URL', { infer: true });
    return {
      enabled: portalToken !== null,
      portalUrl: portalToken && baseUrl ? `${baseUrl}/p/${portalToken}` : null,
    };
  }
}

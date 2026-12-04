import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { AuditAction, RouterLinkAuthMode, RouterLinkStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RadiusClientsSyncService } from './radius-clients-sync.service';
import { EventLogService } from '../events/event-log.service';
import { ErrorCode } from '../../common/error-codes';

/** Acteur système (non-UUID) attribué aux traces d'audit émises par ce cron. */
const RECONCILE_ACTOR = 'system-radius-reconcile';

type DivergentLink = {
  id: string;
  tenantId: string;
  readyRouterIds: string[];
  pendingRouterIds: string[];
};

/**
 * Filet de sécurité de COHÉRENCE DB↔FreeRADIUS (la cause racine du bug des tickets
 * vendus mais inutilisables).
 *
 * À l'activation d'un lien RADIUS, chaque membre reçoit `radiusReadyAt`, puis
 * `clients.conf` est poussé vers FreeRADIUS. Si ce push échoue, la base dit « prêt »
 * mais FreeRADIUS ne connaît pas le NAS : `reconcileDistributable` a (volontairement,
 * fail-closed) laissé `radiusDistributable=false`. Aucune resynchronisation
 * automatique n'existait : l'incohérence persistait jusqu'à une action manuelle.
 *
 * Ce cron détecte cette divergence — lien ACTIVE + RADIUS dont TOUS les membres sont
 * provisionnés (radiusReadyAt) mais qui porte des vouchers non distribuables —, rejoue
 * le push `clients.conf` (RadiusClientsSyncService, idempotent, reconstruit le fichier
 * complet depuis la base) et, si le push réussit, rend les vouchers du lien
 * distribuables. Non bloquant : toute erreur est loguée (jamais le secret), jamais levée.
 */
@Injectable()
export class RadiusReconcileCron {
  private readonly logger = new Logger(RadiusReconcileCron.name);

  // Garde-fou d'auto-chevauchement : un tick lent (push + reload FreeRADIUS) ne doit
  // pas être doublé par le suivant.
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly clientsSync: RadiusClientsSyncService,
    private readonly eventLog: EventLogService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async reconcile(): Promise<void> {
    // Comportement prod gaté : tant que RADIUS_ENABLED=false, aucun lien RADIUS
    // n'est provisionnable et clients.conf n'est jamais poussé → cron inerte.
    if (!this.config.get<boolean>('RADIUS_ENABLED')) return;
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce();
    } catch (err) {
      // Dernier rempart : le cron ne doit jamais remonter d'exception.
      this.logger.error({
        errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
        stage: 'reconcile',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.running = false;
    }
  }

  private async runOnce(): Promise<void> {
    const divergent = await this.findDivergentLinks();
    if (divergent.length === 0) return;

    this.logger.warn({
      event: 'radius.reconcile_divergence_detected',
      links: divergent.map((l) => l.id),
    });

    // Un seul resync couvre tous les liens : RadiusClientsSyncService reconstruit
    // clients.conf en entier depuis la base (pas de delta). Échec non bloquant :
    // on retente au prochain tick. On n'ARMONTE un voucher à distribuable (true)
    // qu'après un push réussi ; la DESCENTE (true→false d'un membre PENDING) est
    // toujours appliquée, étant plus restrictive (fail-closed).
    let pushed = true;
    try {
      await this.clientsSync.sync();
    } catch (err) {
      pushed = false;
      this.logger.error({
        errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
        stage: 'reconcile:clients-sync',
        error: err instanceof Error ? err.message : String(err),
      });
    }

    for (const link of divergent) {
      let up = 0;
      // Montée : membres READY dont des vouchers sont restés false (push manqué).
      if (pushed && link.readyRouterIds.length) {
        const r = await this.prisma.voucher.updateMany({
          where: {
            linkId: link.id,
            routerId: { in: link.readyRouterIds },
            radiusDistributable: false,
          },
          data: { radiusDistributable: true },
        });
        up = r.count;
      }
      // Descente : membres PENDING dont des vouchers sont restés true.
      let down = 0;
      if (link.pendingRouterIds.length) {
        const r = await this.prisma.voucher.updateMany({
          where: {
            linkId: link.id,
            routerId: { in: link.pendingRouterIds },
            radiusDistributable: true,
          },
          data: { radiusDistributable: false },
        });
        down = r.count;
      }
      if (up + down === 0) continue;
      this.logger.log({
        event: 'radius.reconcile_resynced',
        linkId: link.id,
        up,
        down,
      });
      await this.eventLog.success(
        AuditAction.PROVISION,
        'RouterLink',
        link.id,
        {
          op: 'reconcile',
          ready: link.readyRouterIds.length,
          pending: link.pendingRouterIds.length,
          up,
          down,
        },
        { tenantId: link.tenantId, userId: RECONCILE_ACTOR },
      );
    }
  }

  /**
   * Liens ACTIVE+RADIUS portant au moins un voucher dont la distribuabilité diverge
   * de l'état attendu PAR ROUTEUR ÉMETTEUR : un voucher d'un membre READY resté false
   * (push clients.conf manqué), ou d'un membre PENDING resté true. Hors contexte
   * tenant → lecture non filtrée (RouterLink/RouterLinkMember ne sont pas tenant-scopés).
   */
  private async findDivergentLinks(): Promise<DivergentLink[]> {
    const links = await this.prisma.routerLink.findMany({
      where: { status: RouterLinkStatus.ACTIVE, authMode: RouterLinkAuthMode.RADIUS },
      select: {
        id: true,
        tenantId: true,
        routers: { select: { routerId: true, radiusReadyAt: true } },
      },
    });

    const divergent: DivergentLink[] = [];
    for (const link of links) {
      const readyRouterIds = link.routers
        .filter((m) => m.radiusReadyAt !== null)
        .map((m) => m.routerId);
      const pendingRouterIds = link.routers
        .filter((m) => m.radiusReadyAt === null)
        .map((m) => m.routerId);
      if (readyRouterIds.length === 0 && pendingRouterIds.length === 0) continue;

      const [needsUp, needsDown] = await Promise.all([
        readyRouterIds.length
          ? this.prisma.voucher.count({
              where: { linkId: link.id, routerId: { in: readyRouterIds }, radiusDistributable: false },
            })
          : Promise.resolve(0),
        pendingRouterIds.length
          ? this.prisma.voucher.count({
              where: { linkId: link.id, routerId: { in: pendingRouterIds }, radiusDistributable: true },
            })
          : Promise.resolve(0),
      ]);
      if (needsUp + needsDown > 0) {
        divergent.push({ id: link.id, tenantId: link.tenantId, readyRouterIds, pendingRouterIds });
      }
    }
    return divergent;
  }
}

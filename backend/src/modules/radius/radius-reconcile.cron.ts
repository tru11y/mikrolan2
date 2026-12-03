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

type DivergentLink = { id: string; tenantId: string; total: number; ready: number };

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
    // on garde les vouchers non distribuables (fail-closed) et on retentera au
    // prochain tick.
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
    if (!pushed) return;

    for (const link of divergent) {
      const updated = await this.prisma.voucher.updateMany({
        where: { linkId: link.id, radiusDistributable: false },
        data: { radiusDistributable: true },
      });
      this.logger.log({
        event: 'radius.reconcile_resynced',
        linkId: link.id,
        vouchers: updated.count,
      });
      await this.eventLog.success(
        AuditAction.PROVISION,
        'RouterLink',
        link.id,
        { op: 'reconcile', total: link.total, ready: link.ready, vouchers: updated.count },
        { tenantId: link.tenantId, userId: RECONCILE_ACTOR },
      );
    }
  }

  /**
   * Liens ACTIVE+RADIUS dont tous les membres sont provisionnés (radiusReadyAt) mais
   * qui portent au moins un voucher non distribuable : signature d'un push clients.conf
   * manqué. Hors contexte tenant → lecture non filtrée, tous tenants confondus
   * (RouterLink/RouterLinkMember ne sont de toute façon pas tenant-scopés).
   */
  private async findDivergentLinks(): Promise<DivergentLink[]> {
    const links = await this.prisma.routerLink.findMany({
      where: { status: RouterLinkStatus.ACTIVE, authMode: RouterLinkAuthMode.RADIUS },
      select: { id: true, tenantId: true },
    });

    const divergent: DivergentLink[] = [];
    for (const link of links) {
      const [total, ready] = await Promise.all([
        this.prisma.routerLinkMember.count({ where: { linkId: link.id } }),
        this.prisma.routerLinkMember.count({
          where: { linkId: link.id, radiusReadyAt: { not: null } },
        }),
      ]);
      // Distribuabilité attendue = tous les membres prêts (cf. reconcileDistributable).
      if (total === 0 || ready !== total) continue;
      const stale = await this.prisma.voucher.count({
        where: { linkId: link.id, radiusDistributable: false },
      });
      if (stale > 0) {
        divergent.push({ id: link.id, tenantId: link.tenantId, total, ready });
      }
    }
    return divergent;
  }
}

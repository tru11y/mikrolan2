import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import {
  AuditAction,
  ManagementMode,
  RemotePeerStatus,
  RouterLinkAuthMode,
  RouterLinkStatus,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RadiusClientsSyncService } from './radius-clients-sync.service';
import { EventLogService } from '../events/event-log.service';
import { RouterLinkService } from './router-link.service';
import { AlertService } from '../alerting/alert.service';
import { setTenantContext, tenantStore } from '../../common/context/tenant-context';
import { ErrorCode } from '../../common/error-codes';

/** Acteur système (non-UUID) attribué aux traces d'audit émises par ce cron. */
const RECONCILE_ACTOR = 'system-radius-reconcile';

/** Backoff exponentiel plafonné entre deux tentatives d'auto-provisioning. */
const RETRY_BASE_MS = 60 * 1000;
const RETRY_CAP_MS = 60 * 60 * 1000;
/** Nombre d'échecs consécutifs au-delà duquel une alerte (dédupliquée) est émise. */
const FAILURE_ALERT_THRESHOLD = 5;

type PendingMember = {
  id: string;
  routerId: string;
  tenantId: string;
  radiusReadyAt: Date | null;
  radiusLastAttemptAt: Date | null;
  radiusAttempts: number;
  router: { mode: ManagementMode };
};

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
    private readonly routerLinks: RouterLinkService,
    private readonly alerts: AlertService,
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
    // 1) Auto-provisioning des membres PENDING dont le routeur est revenu en
    // ligne (évite une ré-activation manuelle). Fait avant la reconciliation de
    // distribuabilité : un membre passé READY ici sera ensuite détecté comme
    // divergent (vouchers restés false) et remonté.
    await this.autoProvisionPending();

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
   * Tente de provisionner les membres PENDING (radiusReadyAt=null) des liens
   * ACTIVE+RADIUS dont le routeur est REMOTE avec un peer WireGuard actif. Chaque
   * tentative est gardée par un backoff exponentiel plafonné (2^attempts minutes,
   * cap 60 min) basé sur `radiusAttempts`/`radiusLastAttemptAt`, et par un
   * compare-and-set sur `radiusLastAttemptAt` qui évite la course avec un
   * `activate` manuel concurrent. L'échec d'un membre n'empêche jamais les autres
   * et ne lève pas (cron fail-safe). Après N échecs consécutifs → alerte
   * dédupliquée par membre. Après les tentatives, un push clients.conf est rejoué
   * pour enrôler les NAS fraîchement provisionnés côté FreeRADIUS.
   */
  private async autoProvisionPending(): Promise<void> {
    const links = await this.prisma.routerLink.findMany({
      where: { status: RouterLinkStatus.ACTIVE, authMode: RouterLinkAuthMode.RADIUS },
      select: {
        id: true,
        routers: {
          where: { radiusReadyAt: null },
          select: {
            id: true,
            routerId: true,
            tenantId: true,
            radiusReadyAt: true,
            radiusLastAttemptAt: true,
            radiusAttempts: true,
            router: { select: { mode: true } },
          },
        },
      },
    });

    const now = Date.now();
    let provisioned = 0;
    for (const link of links) {
      for (const member of link.routers as PendingMember[]) {
        try {
          if (await this.tryProvisionMember(link.id, member, now)) provisioned++;
        } catch (err) {
          // Un membre ne doit jamais faire tomber la passe.
          this.logger.error({
            errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
            stage: 'auto-provision',
            linkId: link.id,
            routerId: member.routerId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // Enrôle les NAS fraîchement passés READY côté FreeRADIUS (clients.conf +
    // reload). Non bloquant : la montée de distribuabilité sera rejouée par la
    // reconciliation de divergence ci-après (et au prochain tick si le push échoue).
    if (provisioned > 0) {
      try {
        await this.clientsSync.sync();
      } catch (err) {
        this.logger.error({
          errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
          stage: 'auto-provision:clients-sync',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * Traite UN membre PENDING : gate de backoff, claim compare-and-set, puis
   * provisioning sous contexte tenant (requis par RemoteRouterService). Renvoie
   * true si le membre est passé READY.
   */
  private async tryProvisionMember(
    linkId: string,
    member: PendingMember,
    now: number,
  ): Promise<boolean> {
    if (member.router.mode !== ManagementMode.REMOTE) return false;

    // Backoff : ne pas retenter avant l'échéance (2^attempts min, cap 60 min).
    if (member.radiusLastAttemptAt !== null) {
      const delay = Math.min(RETRY_BASE_MS * 2 ** member.radiusAttempts, RETRY_CAP_MS);
      if (now - member.radiusLastAttemptAt.getTime() < delay) return false;
    }

    // Peer WireGuard actif ? Sinon inutile de tenter (routeur injoignable).
    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId: member.routerId, status: RemotePeerStatus.ACTIVE },
      select: { id: true },
    });
    if (!peer) return false;

    // Compare-and-set : ne claim la tentative que si `radiusLastAttemptAt` n'a pas
    // bougé depuis la lecture (évite la double tentative avec un activate manuel).
    const claimed = await this.prisma.routerLinkMember.updateMany({
      where: { id: member.id, radiusLastAttemptAt: member.radiusLastAttemptAt },
      data: { radiusLastAttemptAt: new Date(now) },
    });
    if (claimed.count === 0) return false;

    const ok = await tenantStore.run({}, async () => {
      setTenantContext({
        tenantId: member.tenantId,
        userId: RECONCILE_ACTOR,
        role: UserRole.OWNER,
      });
      return this.routerLinks.provisionMember(
        linkId,
        { id: member.id, routerId: member.routerId, radiusReadyAt: member.radiusReadyAt },
        this.routerLinks.radiusProvisionContext(),
      );
    });

    if (ok) {
      await this.prisma.routerLinkMember.update({
        where: { id: member.id },
        data: { radiusAttempts: 0, radiusLastErrorCode: null },
      });
      this.logger.log({ event: 'radius.auto_provisioned', linkId, routerId: member.routerId });
      return true;
    }

    const attempts = member.radiusAttempts + 1;
    await this.prisma.routerLinkMember.update({
      where: { id: member.id },
      data: { radiusAttempts: attempts, radiusLastErrorCode: ErrorCode.RADIUS_PROVISION_FAILED },
    });
    if (attempts >= FAILURE_ALERT_THRESHOLD) {
      void this.alerts.emit(
        `radius.auto-provision-failed:${member.id}`,
        'Auto-provisioning RADIUS en échec',
        `Le membre ${member.routerId} du lien ${linkId} échoue depuis ${attempts} tentatives.`,
        { linkId, routerId: member.routerId, attempts },
      );
    }
    return false;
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

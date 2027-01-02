import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { Interval } from '@nestjs/schedule';
import {
  AuditAction,
  ManagementMode,
  NotificationType,
  RemotePeerStatus,
  RouterHealth,
  SessionStatus,
  UserRole,
  VoucherStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EventLogService } from '../events/event-log.service';
import { assertObservedRouterIdentity } from '../../common/routeros/router-identity.guard';
import { formatNotifDate } from '../../common/format/datetime';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import { cutHotspotUser, listActive, removeActive } from '../../common/routeros/hotspot.ops';
import { expiryCutMode } from '../../common/routeros/expiry-cut-mode';
import { RouterOsApiError, type ApiRow } from '../../common/routeros/routeros-api.client';
import { withDeadline } from '../../common/utils/with-deadline';
import { RouterGatewayService } from '../router-gateway/router-gateway.service';
import { RouterSyncScheduler, type SchedulerRouter } from './router-sync-scheduler';
import { tenantStore, setTenantContext } from '../../common/context/tenant-context';
import { firstSightActivation } from './first-sight';

export interface LiveSession {
  id: string; // RouterOS .id
  user: string;
  ipAddress: string | null;
  macAddress: string | null;
  bytesIn: string;
  bytesOut: string;
  uptime: string | null;
}

function mapActive(row: ApiRow): LiveSession {
  return {
    id: row['.id'] ?? '',
    user: row.user ?? '',
    ipAddress: row.address ?? null,
    macAddress: row['mac-address'] ?? null,
    bytesIn: row['bytes-in'] ?? '0',
    bytesOut: row['bytes-out'] ?? '0',
    uptime: row.uptime ?? null,
  };
}

// Pire cas légitime d'une lecture : 2 essais × (connexion + login + commande,
// 12 s chacun) + 2 s d'attente. Au-delà le travail est considéré bloqué.
const SYNC_ROUTER_DEADLINE_MS = 90_000;
// Handshake WireGuard considéré périmé (aligné sur le seuil de 150 s du réconciliateur).
const TUNNEL_STALE_MS = 150_000;

interface ExpiredStillActive {
  code: string;
  mikrotikId: string | null;
}

@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);
  private syncTickStartedAt: number | null = null;
  private readonly syncRoutersInFlight = new Set<string>();
  private readonly scheduler = new RouterSyncScheduler({
    now: () => Date.now(),
    listRouters: () => this.listSchedulableRouters(),
    run: (router) => this.syncRouter(router),
    log: (line) => this.logger.log(line),
    warn: (line) => this.logger.warn(line),
  });

  constructor(
    private readonly prisma: PrismaService,
    private readonly remote: RemoteRouterService,
    private readonly events: EventsService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly gateway?: RouterGatewayService,
    @Optional() private readonly eventLog?: EventLogService,
  ) {}

  /** P0 Realtime Router — Phase 1. OFF par défaut : comportement actuel inchangé. */
  private gatewayEnabled(): boolean {
    return process.env['ROUTER_GATEWAY_ENABLED'] === 'true';
  }

  /**
   * Brings the DB in line with what the router reports as connected. First
   * sight of a code promotes its voucher to ACTIVE, opens the Session row and
   * raises a VOUCHER_ACTIVATED notification — this is the only place in the
   * codebase that ever marks a voucher ACTIVE, which is what makes revenue
   * non-zero. Codes that have disappeared close their session, so
   * `activeSessions` can go back down.
   *
   * Both modes funnel through here: REMOTE reads the router over the tunnel
   * (syncActivations), LOCAL has the mobile app post what it read over the LAN
   * (syncFromLan). Requires an open tenant context.
   */
  private async reconcileActive(
    routerId: string,
    tenantId: string,
    active: LiveSession[],
  ): Promise<ExpiredStillActive[]> {
    const now = new Date();
    const codes = [...new Set(active.map((r) => r.user).filter(Boolean))];

    // Ce chemin (sync app/LAN depuis /ip/hotspot/active) ne possède QUE les
    // sessions non-RADIUS (acctSessionId null). Les sessions RADIUS sont gérées
    // par l'accounting FreeRADIUS (clé acctSessionId) : les terminer ou les
    // réécrire ici corromprait leur comptage (usedBytes) et les rouvrirait à tort.
    const open = await this.prisma.session.findMany({
      where: { routerId, status: SessionStatus.ACTIVE, acctSessionId: null },
      select: { id: true, voucher: { select: { code: true } } },
    });
    const ended = open.filter((s) => !codes.includes(s.voucher.code));
    if (ended.length) {
      await this.prisma.session.updateMany({
        where: { id: { in: ended.map((s) => s.id) } },
        data: { status: SessionStatus.TERMINATED, terminatedAt: now },
      });
      const router = await this.prisma.router.findUnique({
        where: { id: routerId },
        select: { alias: true, identity: true },
      });
      const routerName = router?.alias || router?.identity;
      // Poussé sur le flux mais pas persisté en notification : une fin de
      // session est un fait de tableau de bord, pas une alerte à relire.
      for (const session of ended) {
        this.events.publish(tenantId, {
          type: NotificationType.SESSION_ENDED,
          title: `Ticket ${session.voucher.code} déconnecté`,
          body: [routerName && `Routeur ${routerName}`, formatNotifDate(now)]
            .filter(Boolean)
            .join('\n'),
          data: { routerId, sessionId: session.id, code: session.voucher.code },
        });
      }
    }

    const expired: ExpiredStillActive[] = [];
    if (!codes.length) return expired;

    const vouchers = await this.prisma.voucher.findMany({
      where: {
        code: { in: codes },
        OR: [
          { routerId, status: { in: [VoucherStatus.GENERATED, VoucherStatus.ACTIVE] } },
          // Roaming : échu ailleurs, encore connecté ici. Le code est unique par tenant.
          { routerId: { not: routerId }, expiresAt: { lte: now } },
        ],
      },
      select: {
        id: true,
        code: true,
        status: true,
        routerId: true,
        mikrotikId: true,
        expiresAt: true,
        sessions: {
          where: { routerId, acctSessionId: null },
          orderBy: { lastSeenAt: 'desc' },
          take: 1,
          select: { id: true },
        },
        plan: { select: { priceXof: true } },
      },
    });

    for (const voucher of vouchers) {
      const row = active.find((r) => r.user === voucher.code);
      if (!row) continue;
      // `mikrotikId` nul : aucun utilisateur n'est retiré sur un routeur de roaming.
      if (voucher.routerId !== routerId && voucher.expiresAt && voucher.expiresAt <= now) {
        expired.push({ code: voucher.code, mikrotikId: null });
        continue;
      }
      if (voucher.expiresAt && voucher.expiresAt <= now) {
        expired.push({
          code: voucher.code,
          mikrotikId: voucher.routerId === routerId ? voucher.mikrotikId : null,
        });
      }

      const seen = {
        mikrotikId: row.id || null,
        macAddress: row.macAddress,
        ipAddress: row.ipAddress,
        bytesIn: BigInt(row.bytesIn || '0'),
        bytesOut: BigInt(row.bytesOut || '0'),
        lastSeenAt: now,
      };

      // Session already opened for this router: refresh its counters, and
      // reopen it if the same code came back after having been closed. La clé
      // (voucherId, routerId) garantit au plus une session par routeur.
      const existing = voucher.sessions[0];
      if (existing) {
        await this.prisma.session.update({
          where: { id: existing.id },
          data: { ...seen, status: SessionStatus.ACTIVE, terminatedAt: null },
        });
        continue;
      }

      // Revenue snapshot + notification VOUCHER_ACTIVATED : point d'écriture
      // partagé avec le chemin FreeRADIUS (voir first-sight.ts). Le prix vient
      // uniquement de Plan.priceXof lu côté serveur, jamais du client.
      const firstSight = voucher.status === VoucherStatus.GENERATED;
      if (firstSight) {
        const won = await firstSightActivation(
          { prisma: this.prisma, events: this.events, notifications: this.notifications },
          {
            voucherId: voucher.id,
            code: voucher.code,
            planPriceXof: voucher.plan.priceXof,
            routerId,
            tenantId,
            now,
            logger: this.logger,
          },
        );
        if (!won) continue; // another tick got there first
      }

      await this.prisma.session.create({
        data: { tenantId, voucherId: voucher.id, routerId, ...seen },
      });
    }
    return expired;
  }

  /** Ticket déjà échu mais encore connecté (cookie, coupure ratée) : on le recoupe. */
  private async cutExpired(routerId: string, expired: ExpiredStillActive[]): Promise<void> {
    const mode = expiryCutMode();
    if (!expired.length || mode === 'off') return;
    if (mode === 'dry') {
      this.logger.log(`VOUCHER_EXPIRY_DRY_RUN routerId=${routerId} stillActive=${expired.length}`);
      return;
    }
    try {
      await this.remote.run(routerId, async (c) => {
        for (const { code, mikrotikId } of expired) {
          try {
            await cutHotspotUser(c, code, mikrotikId);
          } catch (e) {
            // Refus pour ce ticket : les suivants passent. Connexion perdue : on sort.
            if (!(e instanceof RouterOsApiError)) throw e;
            this.logger.warn(`expired ticket cut refused routerId=${routerId}: ${e.message}`);
          }
        }
      });
    } catch (e) {
      this.logger.warn(`expired session cut failed routerId=${routerId}: ${(e as Error).message}`);
    }
  }

  /**
   * Background poller for REMOTE routers. Runs outside any HTTP request, so it
   * manually opens a tenant context per router (remote.run()/the Prisma tenant
   * middleware both require one).
   */
  @Interval(25_000)
  async syncActivations(): Promise<void> {
    // SYNC_SCHEDULER=legacy : comportement historique (un tick séquentiel sur
    // toute la flotte). Par défaut, l'ordonnanceur par routeur ci-dessous.
    if (!this.legacySync()) return;
    // `@Interval` ne tient pas compte de la durée du tick précédent : sur un
    // routeur lent un tick dépasse 25 s et le suivant démarrerait par-dessus,
    // multipliant les sessions API simultanées sur un petit MikroTik.
    if (this.syncTickStartedAt !== null) {
      this.logger.warn(
        `sync tick SKIPPED_ALREADY_RUNNING runningForMs=${Date.now() - this.syncTickStartedAt}`,
      );
      return;
    }
    const tickStart = Date.now();
    this.syncTickStartedAt = tickStart;
    try {
      const routers = await this.prisma.router.findMany({
        where: { mode: ManagementMode.REMOTE, deletedAt: null },
        select: { id: true, tenantId: true },
      });
      this.logger.log(`sync tick START routers=${routers.length}`);

      const tally = { ok: 0, failed: 0, skipped: 0 };
      for (const router of routers) {
        tally[await this.syncRouter(router)] += 1;
      }
      this.logger.log(
        `sync tick END routers=${routers.length} ok=${tally.ok} failed=${tally.failed} skipped=${tally.skipped} durationMs=${Date.now() - tickStart}`,
      );
    } finally {
      this.syncTickStartedAt = null;
    }
  }

  /**
   * Ordonnanceur par routeur : le dispatcheur (5 s) lance les routeurs dus dans un
   * pool borné. Chaque lecture est exactement `syncRouter` : seule la cadence et
   * la concurrence changent.
   */
  @Interval(5_000)
  async dispatchSync(): Promise<void> {
    if (this.legacySync()) return;
    await this.scheduler.dispatch();
  }

  private legacySync(): boolean {
    return process.env['SYNC_SCHEDULER'] === 'legacy';
  }

  private async listSchedulableRouters(): Promise<SchedulerRouter[]> {
    const rows = await this.prisma.router.findMany({
      where: { mode: ManagementMode.REMOTE, deletedAt: null },
      select: {
        id: true,
        tenantId: true,
        health: true,
        lastHeartbeat: true,
        credEncrypted: true,
        remotePeer: { select: { status: true } },
      },
    });
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      hasCredentials: Boolean(r.credEncrypted),
      hasActivePeer: r.remotePeer?.status === RemotePeerStatus.ACTIVE,
      // Le réconciliateur WireGuard passe le routeur OFFLINE quand le handshake
      // dépasse 150 s ; on ne fait que lire cet état.
      tunnelDown:
        r.health === RouterHealth.OFFLINE &&
        (r.lastHeartbeat === null || now - r.lastHeartbeat.getTime() > TUNNEL_STALE_MS),
    }));
  }

  /**
   * Réutilise la liste déjà lue pour le CA (aucune lecture en plus). Best effort : une erreur
   * ici ne doit JAMAIS faire échouer syncActivations ni entrer dans le résultat CA.
   */
  private publishLive(routerId: string, active: ApiRow[]): void {
    try {
      this.gateway?.publishSessions(routerId, active);
    } catch (e) {
      this.logger.warn(`live publish failed routerId=${routerId}: ${(e as Error).message}`);
    }
  }

  /** Phase 1B — best effort : jamais d'effet sur syncActivations, même si le module live est absent ou lève. */
  private statsReadBlocksSync(routerId: string): boolean {
    try {
      if (!this.gateway?.isStatsReadInFlight(routerId)) return false;
      this.gateway.noteSyncDeferred(routerId);
      return true;
    } catch {
      return false;
    }
  }

  private liveSyncStarted(routerId: string): void {
    try {
      this.gateway?.syncStarted(routerId);
    } catch (e) {
      this.logger.warn(`live sync-start note failed routerId=${routerId}: ${(e as Error).message}`);
    }
  }

  private liveSyncFinished(routerId: string, tenantId: string): void {
    try {
      this.gateway?.syncFinished(routerId, tenantId);
    } catch (e) {
      this.logger.warn(`live sync-finish note failed routerId=${routerId}: ${(e as Error).message}`);
    }
  }

  private noteLiveReadFailure(routerId: string, err: unknown): void {
    try {
      this.gateway?.noteSyncReadFailure(routerId, err);
    } catch (e) {
      this.logger.warn(`live failure note failed routerId=${routerId}: ${(e as Error).message}`);
    }
  }

  /** Une seule lecture RouterOS en cours par routeur ; le verrou est toujours libéré. */
  private async syncRouter(router: {
    id: string;
    tenantId: string;
  }): Promise<'ok' | 'failed' | 'skipped'> {
    if (this.syncRoutersInFlight.has(router.id)) {
      this.logger.warn(`sync router SKIPPED_ALREADY_RUNNING routerId=${router.id}`);
      return 'skipped';
    }
    // Verrou mutuel Phase 1B : une lecture stats de ce routeur est en vol (≤ 10 s) — on diffère ce tick.
    if (this.statsReadBlocksSync(router.id)) {
      this.logger.log(`sync router DEFERRED_STATS_READ routerId=${router.id}`);
      return 'skipped';
    }
    this.syncRoutersInFlight.add(router.id);
    this.liveSyncStarted(router.id);
    const start = Date.now();
    this.logger.log(`sync router START routerId=${router.id}`);
    let status: 'ok' | 'failed' = 'ok';
    let routerRead = false;
    try {
      await withDeadline(
        tenantStore.run({}, async () => {
          setTenantContext({
            tenantId: router.tenantId,
            userId: 'system-activity-sync',
            role: UserRole.OWNER,
          });

          const active = await this.remote.run(
            router.id,
            (c) => listActive(c),
            { retries: 1 },
          );
          routerRead = true;
          const expired = await this.reconcileActive(
            router.id,
            router.tenantId,
            active.map(mapActive),
          );
          this.publishLive(router.id, active);
          await this.cutExpired(router.id, expired);
        }),
        SYNC_ROUTER_DEADLINE_MS,
        `Activation sync ${router.id}`,
      );
    } catch (e) {
      status = 'failed';
      this.logger.warn(
        `Activation sync failed for router ${router.id}: ${(e as Error).message}`,
      );
      if (!routerRead) this.noteLiveReadFailure(router.id, e);
    } finally {
      this.syncRoutersInFlight.delete(router.id);
      this.logger.log(
        `sync router END routerId=${router.id} status=${status} durationMs=${Date.now() - start}`,
      );
      this.liveSyncFinished(router.id, router.tenantId);
    }
    return status;
  }

  /**
   * LOCAL counterpart of syncActivations: the VPS cannot reach a router on a
   * private LAN, so the mobile app reads `/ip/hotspot/active` itself and posts
   * it here. Without this, a free (LOCAL) operator's revenue, clients and
   * per-plan breakdown stay at zero forever.
   */
  async syncFromLan(routerId: string, active: LiveSession[], observedRouterIdentity?: string) {
    const router = await this.getRouter(routerId);
    if (router.mode === ManagementMode.REMOTE) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.SESSION_DISCONNECT_FAILED, 'Routeur distant : les sessions sont synchronisées par le serveur');
    }
    // AVANT toute mutation (clôture de Session, activation de Voucher, CA) : la liste doit provenir
    // du MikroTik associé à ce routerId, pas d'un autre routeur au même adresse LAN.
    await assertObservedRouterIdentity({
      routerId,
      expectedIdentity: router.identity,
      observedRouterIdentity,
      operation: 'LAN_SESSION_SYNC',
      audit: (reason, meta) => this.eventLog?.warning(AuditAction.REJECT, 'Router', routerId, { reason, ...meta }, { tenantId: router.tenantId }),
    });
    await this.reconcileActive(routerId, router.tenantId, active);
    return { synced: active.length };
  }

  /**
   * Live list of everyone connected to the hotspot (not just mikrolan codes).
   * REMOTE routers are read over the tunnel; LOCAL (free) routers are read by
   * the mobile app directly over the LAN.
   */
  async live(routerId: string): Promise<LiveSession[]> {
    const router = await this.getRouter(routerId);
    if (router.mode === ManagementMode.REMOTE) {
      // P0 Realtime Router — Phase 1 (UI uniquement) : sous flag, mutualisée via
      // RouterGateway au lieu d'un `remote.run` indépendant par écran ouvert.
      // `syncActivations`/`syncRouter` ne passent JAMAIS par ici, quel que soit le flag.
      if (this.gatewayEnabled() && this.gateway) {
        const snapshot = await this.gateway.getLiveSnapshot(routerId, 'sessions');
        return snapshot.sessions ?? [];
      }
      const active = await this.remote.run(
        routerId,
        (c) => listActive(c),
        { retries: 1 },
      );
      return active.map(mapActive);
    }
    // LOCAL : le serveur ne peut pas interroger le routeur directement.
    // On renvoie les sessions ACTIVE synchronisées par le mobile via /sync.
    const rows = await this.prisma.session.findMany({
      where: { routerId, status: SessionStatus.ACTIVE },
      select: {
        mikrotikId: true,
        ipAddress: true,
        macAddress: true,
        bytesIn: true,
        bytesOut: true,
        startedAt: true,
        voucher: { select: { code: true } },
      },
    });
    return rows.map((r) => ({
      id: r.mikrotikId ?? '',
      user: r.voucher.code,
      ipAddress: r.ipAddress,
      macAddress: r.macAddress,
      bytesIn: String(r.bytesIn ?? 0),
      bytesOut: String(r.bytesOut ?? 0),
      uptime: r.startedAt
        ? `${Math.round((Date.now() - r.startedAt.getTime()) / 1000)}s`
        : null,
    }));
  }

  async terminate(routerId: string, mikrotikId: string) {
    const router = await this.getRouter(routerId);
    if (router.mode !== ManagementMode.REMOTE) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.SESSION_DISCONNECT_FAILED, 'Routeur local : déconnexion via le LAN');
    }
    await this.remote.run(routerId, (c) => removeActive(c, mikrotikId));

    // Close the DB row too, otherwise the session stays ACTIVE forever and the
    // "sessions actives" counter never comes back down.
    await this.prisma.session.updateMany({
      where: { routerId, mikrotikId, status: SessionStatus.ACTIVE },
      data: { status: SessionStatus.TERMINATED, terminatedAt: new Date() },
    });
    return { terminated: true };
  }

  private async getRouter(routerId: string) {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { id: true, mode: true, tenantId: true, identity: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');
    return router;
  }
}

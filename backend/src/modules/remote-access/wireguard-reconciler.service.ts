import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  AccessMode,
  NotificationType,
  RemotePeerStatus,
  RemoteTunnelCloseReason,
  RouterHealth,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { WireGuardService } from '../../common/wireguard/wireguard.service';
import { RemoteTunnelService } from './tunnel/remote-tunnel.service';
import { TunnelSessionRegistry } from './tunnel/tunnel-session.registry';
import { DEGRADED_THRESHOLD } from '../routers/router-health.cron';

const RECONCILE_INTERVAL_MS = 20_000;
const PENDING_EXPIRY_MS = 5 * 60 * 1000;
// A router is ONLINE when its tunnel handshaked within this window. WireGuard
// only re-handshakes every ~120s under normal keepalive-driven traffic (see
// pushWireGuard.ts persistent-keepalive=25), so a threshold below that made a
// perfectly healthy tunnel flip OFFLINE for ~45s every cycle — spamming a
// "routeur injoignable" toast on the mobile app on each false transition.
const HANDSHAKE_FRESH_S = 150;

/** Seuls les peers dont la fenêtre d'accès est encore ouverte ont des règles DNAT. */
export function openAccessWindows<
  T extends { accessOpenUntil: Date | null; accessSourceIp: string | null },
>(peers: T[], now: Date): (T & { accessSourceIp: string })[] {
  return peers.filter(
    (p): p is T & { accessSourceIp: string } =>
      p.accessSourceIp !== null &&
      p.accessOpenUntil !== null &&
      p.accessOpenUntil.getTime() > now.getTime(),
  );
}

/**
 * Keeps the wg-mgmt interface in sync with the DB (source of truth). Runtime
 * `wg set` peers do not survive a wg/VPS restart, which silently makes every
 * PRO router unreachable over the tunnel. Reconciling on boot and periodically
 * self-heals that: after any restart, ACTIVE peers are re-applied and revoked
 * ones pruned — no manual `wg set` ever needed. Runs without tenant context,
 * so the isolation middleware leaves the query unscoped (all tenants).
 */
@Injectable()
export class WireGuardReconciler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WireGuardReconciler.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly wg: WireGuardService,
    private readonly tunnel: RemoteTunnelService,
    private readonly tunnelRegistry: TunnelSessionRegistry,
  ) {}

  onModuleInit(): void {
    void this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), RECONCILE_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async reconcile(): Promise<void> {
    try {
      await this.expireStalePending();
      await this.reconcileServerOrphans();
      const peers = await this.prisma.remotePeer.findMany({
        where: { status: RemotePeerStatus.ACTIVE },
        select: {
          wgPublicKey: true,
          wgIp: true,
          allocatedPort: true,
          routerId: true,
          webfigPort: true,
          sshPort: true,
          winboxPort: true,
          accessOpenUntil: true,
          accessSourceIp: true,
          accessMode: true,
          id: true,
        },
      });
      // Les peers PENDING non expirés (fenêtre d'activation en cours, cf.
      // provision()) doivent rester dans le set « wanted » de syncPeers, sinon
      // le pruning ACTIVE-only les élaguerait de l'interface au cycle suivant
      // (≤20s) avant la fin de leur fenêtre → activation en échec (NO_HANDSHAKE).
      const pendingWanted = await this.prisma.remotePeer.findMany({
        where: {
          status: RemotePeerStatus.PENDING,
          provisionedAt: { gte: new Date(Date.now() - PENDING_EXPIRY_MS) },
        },
        select: { wgPublicKey: true, wgIp: true },
      });
      await this.wg.syncPeers([...peers, ...pendingWanted]);
      // Exclut les peers en mode TUNNEL : aucune règle DNAT (sinon le reconciler
      // republierait les ports hauts bloqués en WiFi filtrant).
      const directWindows = openAccessWindows(peers, new Date()).filter(
        (p) => p.accessMode === AccessMode.DIRECT,
      );
      await this.wg.syncDnat(directWindows);
      await this.closeExpiredWindows(peers);
      await this.updateHealth(peers);
    } catch (e) {
      this.logger.error(
        `WireGuard reconcile failed: ${e instanceof Error ? e.message : e}`,
      );
    }
  }

  private async closeExpiredWindows(
    peers: { id: string; accessMode: AccessMode; accessOpenUntil: Date | null }[],
  ): Promise<void> {
    const now = Date.now();
    // Coupe les sockets tunnel vivantes dont la fenêtre vient d'expirer.
    for (const p of peers) {
      if (
        p.accessMode === AccessMode.TUNNEL &&
        p.accessOpenUntil !== null &&
        p.accessOpenUntil.getTime() <= now
      ) {
        this.tunnelRegistry.closeByPeer(p.id, RemoteTunnelCloseReason.EXPIRED);
      }
    }
    await this.tunnel.closeExpiredSessions();
    await this.prisma.remotePeer.updateMany({
      where: { accessOpenUntil: { lte: new Date() } },
      data: {
        accessOpenUntil: null,
        accessSourceIp: null,
        accessMode: AccessMode.DIRECT,
      },
    });
  }

  /**
   * Nettoie les peers ORPHELINS : présents sur l'interface wg du serveur mais
   * sans ligne RemotePeer en base. Ce cas survient quand `teardownTenantRemoteAccess`
   * échoue à couper WireGuard (best-effort, hors transaction) alors que la purge
   * supprime quand même les lignes DB : le peer reste alors sur l'interface sans
   * source de vérité, consommant une entrée wg indéfiniment.
   *
   * On énumère l'état serveur réel (`wg show dump` via `livePeers`) et on retire
   * toute clé publique sans RemotePeer correspondant (tous statuts confondus :
   * un peer PENDING ou ACTIVE est légitime et ne doit jamais être touché ici,
   * contrairement au pruning ACTIVE-only de `syncPeers`). Best-effort et
   * idempotent : un échec sur un peer est journalisé sans casser la boucle ni le
   * cycle. Les règles DNAT résiduelles d'un orphelin n'ont pas à être retirées
   * ici : `syncDnat` vide puis reconstruit entièrement la chaîne à chaque cycle.
   */
  private async reconcileServerOrphans(): Promise<{
    detected: number;
    reconciled: number;
  }> {
    const orphanKeys = await this.findOrphanKeys();
    let reconciled = 0;
    for (const pk of orphanKeys) {
      this.logger.warn(
        `Orphan WG peer ${pk} has no RemotePeer row — removing from interface`,
      );
      try {
        await this.wg.removePeer(pk);
        reconciled++;
      } catch (err) {
        this.logger.warn(
          `Orphan peer removal failed for ${pk}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    return { detected: orphanKeys.length, reconciled };
  }

  /**
   * Clés publiques présentes sur l'interface wg sans ligne RemotePeer (orphelins).
   * Lecture seule, idempotente. Retourne `[]` quand l'état est indéterminé (wg
   * désactivé ou `wg show dump` illisible) : un état inconnu n'est jamais compté
   * comme « zéro orphelin prouvé », ce qui évite toute fausse alerte côté
   * observabilité.
   */
  private async findOrphanKeys(): Promise<string[]> {
    if (!this.wg.enabled) return [];
    let livePublicKeys: string[];
    try {
      livePublicKeys = Object.keys(await this.wg.livePeers());
    } catch (e) {
      this.logger.warn(
        `Orphan reconcile: listing live peers failed: ${e instanceof Error ? e.message : e}`,
      );
      return [];
    }
    if (livePublicKeys.length === 0) return [];

    const known = await this.prisma.remotePeer.findMany({
      where: { wgPublicKey: { in: livePublicKeys } },
      select: { wgPublicKey: true },
    });
    const knownKeys = new Set(known.map((p: { wgPublicKey: string }) => p.wgPublicKey));

    return livePublicKeys.filter((pk) => !knownKeys.has(pk));
  }

  /**
   * Compteur d'observabilité : nombre d'orphelins actuellement présents sur
   * l'interface, sans aucune mutation. Utilisé par l'alerte de seuil planifiée.
   * La purge reste assurée par la boucle `reconcile()` ; ce backlog devrait donc
   * rester proche de zéro, un dépassement signalant que la purge échoue.
   */
  async countOrphans(): Promise<number> {
    return (await this.findOrphanKeys()).length;
  }

  private async expireStalePending(): Promise<void> {
    const cutoff = new Date(Date.now() - PENDING_EXPIRY_MS);
    const stale = await this.prisma.remotePeer.findMany({
      where: { status: RemotePeerStatus.PENDING, provisionedAt: { lt: cutoff } },
      select: { id: true, wgPublicKey: true, wgIp: true, allocatedPort: true, routerId: true, webfigPort: true, sshPort: true, winboxPort: true },
    });
    for (const peer of stale) {
      this.logger.warn(`Auto-revoking stale PENDING peer for router ${peer.routerId} (provisioned > 5 min ago)`);
      try {
        await this.wg.removePeer(peer.wgPublicKey);
        await this.wg.removeDnat(
          peer.wgIp,
          peer.allocatedPort,
          {
            webfigPort: peer.webfigPort,
            sshPort: peer.sshPort,
            winboxPort: peer.winboxPort,
          },
          null,
        );
      } catch (err) {
        this.logger.warn(`WG cleanup for stale peer failed: ${err instanceof Error ? err.message : err}`);
      }
      await this.prisma.remotePeer.update({
        where: { id: peer.id },
        data: { status: RemotePeerStatus.REVOKED, revokedAt: new Date() },
      });
    }
  }

  /**
   * Heartbeat: a REMOTE router is ONLINE iff its WireGuard peer handshaked
   * recently. Fixes the "hors ligne" badge on reachable routers (health stayed
   * UNKNOWN with no poller). LOCAL routers are untouched (no tunnel to observe).
   */
  private async updateHealth(
    peers: { wgPublicKey: string; routerId: string }[],
  ): Promise<void> {
    if (!peers.length) return;
    const handshakes = await this.wg.latestHandshakes();
    const now = Math.floor(Date.now() / 1000);
    for (const p of peers) {
      const last = handshakes[p.wgPublicKey] ?? 0;
      const online = last > 0 && now - last < HANDSHAKE_FRESH_S;

      // On lit l'état précédent pour n'émettre que sur la transition : sans
      // ça un routeur éteint réémettrait une alerte toutes les minutes.
      const before = await this.prisma.router.findUnique({
        where: { id: p.routerId },
        select: { health: true, tenantId: true, identity: true, alias: true, syncFailCount: true },
      });

      // Handshake frais ≠ API RouterOS joignable : un routeur dont l'API timeout
      // en boucle (syncFailCount au seuil) reste DEGRADED malgré le tunnel up, au
      // lieu d'être faussement repassé ONLINE — ce qui le sortirait du DEGRADED et
      // relancerait la boucle d'échecs du cron d'expiration.
      const apiDown = (before?.syncFailCount ?? 0) >= DEGRADED_THRESHOLD;
      const next = online
        ? apiDown
          ? RouterHealth.DEGRADED
          : RouterHealth.ONLINE
        : RouterHealth.OFFLINE;

      await this.prisma.router.update({
        where: { id: p.routerId },
        data: {
          health: next,
          ...(online ? { lastHeartbeat: new Date(last * 1000) } : {}),
        },
      });

      if (before && before.health === RouterHealth.ONLINE && !online) {
        this.events.publish(before.tenantId, {
          type: NotificationType.ROUTER_OFFLINE,
          title: 'Routeur injoignable',
          body: `${before.alias || before.identity} ne répond plus.`,
          data: { routerId: p.routerId },
        });
      } else if (before && before.health !== RouterHealth.ONLINE && online) {
        this.events.publish(before.tenantId, {
          type: NotificationType.ROUTER_ONLINE,
          title: 'Routeur de nouveau joignable',
          body: `${before.alias || before.identity} est de retour en ligne.`,
          data: { routerId: p.routerId },
        });
      }
    }
  }
}

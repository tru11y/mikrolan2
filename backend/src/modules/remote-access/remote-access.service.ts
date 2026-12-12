import {
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import * as net from 'node:net';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { ConfigService } from '@nestjs/config';
import {
  AccessMode,
  AuditAction,
  ManagementMode,
  Prisma,
  type RemotePeer,
  RemotePeerStatus,
  RemoteTunnelCloseReason,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { WireGuardService, SSH_PORT_OFFSET, WINBOX_PORT_OFFSET } from '../../common/wireguard/wireguard.service';
import { generateWgKeyPair } from '../../common/wireguard/wg-keys';
import { getTenantContext } from '../../common/context/tenant-context';
import type { AppConfig } from '../../config/configuration';
import { EventLogService, describeFailure } from '../events/event-log.service';
import { LEGAL_VERSIONS } from '../legal/legal.versions';
import { RemoteTunnelService } from './tunnel/remote-tunnel.service';
import { TunnelSessionRegistry } from './tunnel/tunnel-session.registry';

export type AccessModeDto = 'DIRECT' | 'TUNNEL';

// Clé du verrou advisory du provisionnement (allocation wgIp/port globale).
const PROVISION_LOCK_KEY = 7_410_003;

const TUNNEL_SERVICES = [
  { name: 'webfig', id: 1 },
  { name: 'ssh', id: 2 },
  { name: 'winbox', id: 3 },
] as const;

function ipToInt(ip: string): number {
  return ip
    .split('.')
    .reduce((acc, oct) => (acc << 8) + Number.parseInt(oct, 10), 0)>>>0;
}
function intToIp(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

export interface ProvisionBundle {
  routerId: string;
  wgIp: string;
  allocatedPort: number;
  serverPublicKey: string;
  endpoint: string;
  peerPublicKey: string;
  // Returned exactly once — the router's private key is never stored server-side.
  routerPrivateKey: string;
  // Echo back the service ports the DNAT actually targets, so the mobile app
  // can display them and detect drift on the next provision.
  webfigPort: number;
  sshPort: number;
  winboxPort: number;
}

@Injectable()
export class RemoteAccessService {
  private readonly logger = new Logger(RemoteAccessService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
    private readonly wg: WireGuardService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly eventLog: EventLogService,
    private readonly tunnel: RemoteTunnelService,
    private readonly tunnelRegistry: TunnelSessionRegistry,
  ) {}

  provision(
    routerId: string,
    actorId: string,
    servicePorts: {
      webfigPort?: number;
      sshPort?: number;
      winboxPort?: number;
    } = {},
  ) {
    return this.eventLog.guard({ action: AuditAction.PROVISION, entityType: 'Router', entityId: routerId, actor: { userId: actorId } }, () => this.provisionInner(routerId, actorId, servicePorts));
  }

  private async provisionInner(
    routerId: string,
    actorId: string,
    servicePorts: {
      webfigPort?: number;
      sshPort?: number;
      winboxPort?: number;
    } = {},
  ): Promise<ProvisionBundle> {
    const tenantId = getTenantContext()?.tenantId;
    if (!tenantId || !(await this.subscriptions.isRemoteAllowed(tenantId))) {
      throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.SUBSCRIPTION_TIER_INSUFFICIENT, 'La gestion à distance nécessite un abonnement payant actif.');
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { remoteAccessVersion: true },
    });
    if (tenant?.remoteAccessVersion !== LEGAL_VERSIONS.remoteAccess) {
      throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.REMOTE_ACCESS_AUTH_REQUIRED, "Autorisation d'accès distant requise : acceptez-la avant d'activer la gestion à distance.");
    }

    const router = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { id: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');

    const keys = generateWgKeyPair();
    const serverPublicKey = this.wg.serverPublicKey;
    const endpoint = this.wg.endpoint;

    // Fall back to RouterOS out-of-the-box values when the client hasn't
    // probed them (older mobile builds, or the router API was unreachable).
    // The reconciler + DB defaults keep these consistent.
    const webfigPort = servicePorts.webfigPort ?? 80;
    const sshPort = servicePorts.sshPort ?? 22;
    const winboxPort = servicePorts.winboxPort ?? 8291;

    const data = {
      wgPublicKey: keys.publicKey,
      serverPublicKey,
      endpoint,
      status: RemotePeerStatus.PENDING,
      provisionedAt: new Date(),
      revokedAt: null,
      accessOpenUntil: null,
      accessSourceIp: null,
      webfigPort,
      sshPort,
      winboxPort,
    };

    // Réservation en base AVANT `wg set` : sans elle, deux provisionnements
    // simultanés allouaient la même wgIp et le second `addPeer` retirait l'IP
    // au premier peer. Le verrou advisory global (cf. reserve) sérialise
    // contrôle d'état, allocation et écriture jusqu'au COMMIT.
    const { previous, wgIp, allocatedPort } = await this.reserve(async (tx) => {
      const existing = await tx.remotePeer.findFirst({ where: { routerId } });
      if (existing && existing.status === RemotePeerStatus.ACTIVE) {
        throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.REMOTE_ACCESS_ALREADY_ACTIVE, 'La gestion à distance est déjà activée pour ce routeur.');
      }
      if (existing && existing.status === RemotePeerStatus.PENDING) {
        throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.REMOTE_ACCESS_ALREADY_ACTIVE, 'Un provisionnement est déjà en cours pour ce routeur.');
      }
      // Reuse the router's existing tunnel IP/port on re-provision (previously
      // revoked) so the address stays stable and never drifts from what the
      // router already holds; only allocate fresh for a brand-new router.
      if (existing) {
        await tx.remotePeer.update({ where: { id: existing.id }, data });
        return { previous: existing, wgIp: existing.wgIp, allocatedPort: existing.allocatedPort };
      }
      const allocation = await this.allocate(tx);
      await tx.remotePeer.create({ data: { routerId, tenantId, ...allocation, ...data } });
      return { previous: null, ...allocation };
    });

    try {
      await this.wg.addPeer(keys.publicKey, wgIp);
    } catch (err) {
      this.logger.warn(`WireGuard provision failed for router ${routerId}: ${err instanceof Error ? err.message : err}`);
      await this.releaseReservation(routerId, keys.publicKey, previous);
      const failure = new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_PROVISION_FAILED, "Impossible d'activer la gestion à distance pour le moment. Réessayez plus tard.");
      await this.eventLog.failure(AuditAction.PROVISION, 'Router', routerId, failure, {
        cause: describeFailure(err).error,
      }, { tenantId, userId: actorId });
      throw failure;
    }

    await this.audit(tenantId, actorId, AuditAction.PROVISION, routerId, {
      wgIp,
      allocatedPort,
    });

    return {
      routerId,
      wgIp,
      allocatedPort,
      serverPublicKey,
      endpoint,
      peerPublicKey: keys.publicKey,
      routerPrivateKey: keys.privateKey,
      webfigPort,
      sshPort,
      winboxPort,
    };
  }

  revoke(routerId: string, actorId: string) {
    return this.eventLog.guard({ action: AuditAction.REVOKE, entityType: 'Router', entityId: routerId, actor: { userId: actorId } }, () => this.revokeInner(routerId, actorId));
  }

  private async revokeInner(routerId: string, actorId: string) {
    const tenantId = getTenantContext()?.tenantId;
    const peer = await this.prisma.remotePeer.findFirst({ where: { routerId } });
    if (!peer) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.REMOTE_ACCESS_NOT_FOUND, 'Aucun accès à distance actif pour ce routeur.');

    // Coupe les sessions tunnel vivantes + base avant de retirer le peer WG.
    this.tunnelRegistry.closeByPeer(peer.id, RemoteTunnelCloseReason.REVOKED);
    await this.tunnel.revokeOpenSessions(peer.id, RemoteTunnelCloseReason.REVOKED);

    let wgRemovalFailure: Prisma.InputJsonObject | null = null;
    try {
      await this.wg.removePeer(peer.wgPublicKey);
      await this.wg.removeDnat(peer.wgIp, peer.allocatedPort, {
        webfigPort: peer.webfigPort,
        sshPort: peer.sshPort,
        winboxPort: peer.winboxPort,
      }, peer.accessSourceIp);
    } catch (err) {
      this.logger.warn(`WireGuard peer removal failed (proceeding with DB revocation): ${err instanceof Error ? err.message : err}`);
      wgRemovalFailure = { ...describeFailure(err), errorCode: ErrorCode.WG_PEER_REMOVAL_FAILED };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.remotePeer.update({
        where: { id: peer.id },
        data: {
          status: RemotePeerStatus.REVOKED,
          revokedAt: new Date(),
          accessOpenUntil: null,
          accessSourceIp: null,
        },
      });
      await tx.router.update({
        where: { id: routerId },
        data: { mode: ManagementMode.LOCAL },
      });
    });

    if (wgRemovalFailure) {
      await this.eventLog.warning(AuditAction.REVOKE, 'Router', routerId, wgRemovalFailure, { tenantId, userId: actorId });
    } else {
      await this.audit(tenantId, actorId, AuditAction.REVOKE, routerId, {});
    }
    return { revoked: true };
  }

  activate(routerId: string, actorId: string) {
    return this.eventLog.guard(
      { action: AuditAction.ACTIVATE, entityType: 'Router', entityId: routerId, actor: { userId: actorId } },
      () => this.activateInner(routerId, actorId),
    );
  }

  private async activateInner(routerId: string, actorId: string) {
    const tenantId = getTenantContext()?.tenantId;
    const peer = await this.prisma.remotePeer.findFirst({ where: { routerId } });
    if (!peer || peer.status !== RemotePeerStatus.PENDING) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.REMOTE_ACTIVATION_NOT_PENDING,
        'Aucun provisionnement en attente pour ce routeur.',
      );
    }

    const handshakes = await this.wg.latestHandshakes();
    const lastHandshake = handshakes[peer.wgPublicKey] ?? 0;
    const nowSec = Math.floor(Date.now() / 1000);
    if (lastHandshake === 0 || nowSec - lastHandshake > 150) {
      throw new BusinessException(
        HttpStatus.PRECONDITION_FAILED,
        ErrorCode.REMOTE_ACTIVATION_NO_HANDSHAKE,
        'Le tunnel WireGuard n\'a pas encore établi de connexion. Vérifiez la configuration réseau du routeur.',
      );
    }

    const apiReachable = await this.tcpProbe(peer.wgIp, 8728, 5000);
    if (!apiReachable) {
      throw new BusinessException(
        HttpStatus.PRECONDITION_FAILED,
        ErrorCode.REMOTE_ACTIVATION_API_UNREACHABLE,
        'Le tunnel est actif mais l\'API RouterOS (port 8728) ne répond pas.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.remotePeer.update({
        where: { id: peer.id },
        data: { status: RemotePeerStatus.ACTIVE },
      });
      await tx.router.update({
        where: { id: routerId },
        data: { mode: ManagementMode.REMOTE },
      });
    });

    await this.audit(tenantId, actorId, AuditAction.ACTIVATE, routerId, {
      wgIp: peer.wgIp,
      handshakeAgeSec: nowSec - lastHandshake,
    });

    return { activated: true };
  }

  cancelProvision(routerId: string, actorId: string) {
    return this.eventLog.guard(
      { action: AuditAction.REVOKE, entityType: 'Router', entityId: routerId, actor: { userId: actorId } },
      () => this.cancelProvisionInner(routerId, actorId),
    );
  }

  private async cancelProvisionInner(routerId: string, actorId: string) {
    const tenantId = getTenantContext()?.tenantId;
    const peer = await this.prisma.remotePeer.findFirst({ where: { routerId } });
    if (!peer || peer.status !== RemotePeerStatus.PENDING) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.REMOTE_ACTIVATION_NOT_PENDING,
        'Aucun provisionnement en attente à annuler.',
      );
    }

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
      this.logger.warn(`WireGuard cleanup on cancel failed (proceeding): ${err instanceof Error ? err.message : err}`);
    }

    await this.prisma.remotePeer.update({
      where: { id: peer.id },
      data: { status: RemotePeerStatus.REVOKED, revokedAt: new Date() },
    });

    await this.audit(tenantId, actorId, AuditAction.REVOKE, routerId, { cancelledProvision: true });
    return { cancelled: true };
  }

  private tcpProbe(host: string, port: number, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      const timer = setTimeout(() => { socket.destroy(); resolve(false); }, timeoutMs);
      socket.connect(port, host, () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => { clearTimeout(timer); socket.destroy(); resolve(false); });
    });
  }

  async status(routerId: string) {
    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId },
      select: {
        status: true,
        wgIp: true,
        allocatedPort: true,
        endpoint: true,
        provisionedAt: true,
        revokedAt: true,
        webfigPort: true,
        sshPort: true,
        winboxPort: true,
        accessOpenUntil: true,
        accessSourceIp: true,
        accessMode: true,
      },
    });
    if (!peer) return { status: 'NONE' as const };

    const { accessSourceIp, ...publicPeer } = peer;
    const windowOpen =
      accessSourceIp !== null &&
      peer.accessOpenUntil !== null &&
      peer.accessOpenUntil.getTime() > Date.now();
    // En TUNNEL, accessUrls reste null (l'accès passe par le tunnel WSS, pas
    // par des ports publics) : jamais de ticket exposé ici. Le défaut DB de la
    // colonne est DIRECT (@default(DIRECT)) ; on teste donc != TUNNEL plutôt que
    // == DIRECT pour que les fenêtres ouvertes avant l'ajout du champ (accessMode
    // null/unset) retombent sur DIRECT au lieu de masquer l'accès direct.
    const accessUrls =
      peer.status === 'ACTIVE' && windowOpen && peer.accessMode !== AccessMode.TUNNEL
        ? this.buildAccessUrls(peer.allocatedPort)
        : null;

    return { ...publicPeer, accessUrls };
  }

  /**
   * Ouvre pour `durationMinutes` l'accès WebFig/SSH/Winbox depuis `sourceIp`
   * uniquement. Un nouvel appel remplace la fenêtre précédente (autre IP
   * incluse). L'expiration est appliquée par le reconciler.
   */
  openAccess(
    routerId: string,
    actorId: string,
    sourceIp: string,
    durationMinutes: number,
    mode: AccessModeDto = 'DIRECT',
  ) {
    return this.eventLog.guard({ action: AuditAction.CONNECT, entityType: 'Router', entityId: routerId, actor: { userId: actorId } }, () => this.openAccessInner(routerId, actorId, sourceIp, durationMinutes, mode));
  }

  private async openAccessInner(
    routerId: string,
    actorId: string,
    sourceIp: string,
    durationMinutes: number,
    mode: AccessModeDto,
  ) {
    const tenantId = getTenantContext()?.tenantId;
    if (!tenantId || !(await this.subscriptions.isRemoteAllowed(tenantId))) {
      throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.SUBSCRIPTION_TIER_INSUFFICIENT, 'La gestion à distance nécessite un abonnement payant actif.');
    }
    const peer = await this.prisma.remotePeer.findFirst({ where: { routerId } });
    if (!peer || peer.status !== RemotePeerStatus.ACTIVE) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.REMOTE_ACCESS_NOT_FOUND, 'Aucun accès à distance actif pour ce routeur.');
    }

    const ports = { webfigPort: peer.webfigPort, sshPort: peer.sshPort, winboxPort: peer.winboxPort };
    const expiresAt = new Date(Date.now() + durationMinutes * 60_000);

    if (mode === 'TUNNEL') {
      return this.openTunnelAccess(peer, tenantId, routerId, actorId, sourceIp, expiresAt, ports);
    }

    try {
      await this.wg.removeDnat(peer.wgIp, peer.allocatedPort, ports, peer.accessSourceIp);
      await this.wg.addDnat(peer.wgIp, peer.allocatedPort, ports, sourceIp);
    } catch (err) {
      this.logger.warn(`Open access failed for router ${routerId}: ${err instanceof Error ? err.message : err}`);
      throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_PROVISION_FAILED, "Impossible d'ouvrir l'accès à distance pour le moment. Réessayez plus tard.");
    }
    await this.prisma.remotePeer.update({
      where: { id: peer.id },
      data: { accessOpenUntil: expiresAt, accessSourceIp: sourceIp, accessMode: AccessMode.DIRECT },
    });

    await this.audit(tenantId, actorId, AuditAction.CONNECT, routerId, {
      mode: 'DIRECT',
      sourceIp,
      expiresAt: expiresAt.toISOString(),
    });
    return { expiresAt, accessMode: 'DIRECT' as const, accessUrls: this.buildAccessUrls(peer.allocatedPort) };
  }

  /**
   * Fenêtre d'accès TUNNEL : AUCUNE règle iptables posée (removeDnat d'une
   * éventuelle fenêtre DIRECT uniquement). Le reconciler exclut accessMode=TUNNEL
   * du DNAT. Un ticket usage unique (TTL 60 s) est émis ; les sessions tunnel
   * précédentes du peer sont coupées (REPLACED, live + base).
   */
  private async openTunnelAccess(
    peer: { id: string; wgIp: string; allocatedPort: number; accessSourceIp: string | null; webfigPort: number; sshPort: number; winboxPort: number },
    tenantId: string,
    routerId: string,
    actorId: string,
    sourceIp: string,
    expiresAt: Date,
    ports: { webfigPort: number; sshPort: number; winboxPort: number },
  ) {
    // Retire les règles d'une éventuelle ancienne fenêtre DIRECT ; on n'en pose
    // aucune nouvelle (le trafic sort par l'IP WG via le relais applicatif).
    try {
      await this.wg.removeDnat(peer.wgIp, peer.allocatedPort, ports, peer.accessSourceIp);
    } catch (err) {
      this.logger.warn(`Open tunnel: stale DNAT removal failed (reconciler will prune): ${err instanceof Error ? err.message : err}`);
    }

    // Réserve le quota et émet le ticket AVANT toute mutation persistée du peer :
    // issueTicket contrôle le quota en toute première instruction (aucune écriture
    // avant un éventuel throw REMOTE_TUNNEL_LIMIT), donc un rejet quota laisse le
    // peer intact — pas de fenêtre TUNNEL demi-ouverte sans session. On évite une
    // transaction : removeDnat/closeByPeer sont des effets hors-DB qu'elle ne
    // rollbackerait pas ; l'ordre issueTicket-d'abord est le seul réellement atomique.
    const issued = await this.tunnel.issueTicket({
      tenantId,
      routerId,
      peerId: peer.id,
      userId: actorId,
      sourceIp,
      expiresAt,
    });

    // Quota acquis : coupe les connexions vivantes précédentes puis ouvre la fenêtre.
    this.tunnelRegistry.closeByPeer(peer.id, RemoteTunnelCloseReason.REPLACED);
    await this.prisma.remotePeer.update({
      where: { id: peer.id },
      data: { accessOpenUntil: expiresAt, accessSourceIp: sourceIp, accessMode: AccessMode.TUNNEL },
    });

    await this.audit(tenantId, actorId, AuditAction.CONNECT, routerId, {
      mode: 'TUNNEL',
      sourceIp,
      expiresAt: expiresAt.toISOString(),
      sessionId: issued.session.id,
    });

    return {
      expiresAt,
      accessMode: 'TUNNEL' as const,
      tunnel: {
        url: this.config.get('REMOTE_TUNNEL_URL', { infer: true }),
        ticket: issued.ticket,
        ticketExpiresInSec: issued.ticketExpiresInSec,
        services: TUNNEL_SERVICES,
      },
      accessUrls: null,
    };
  }

  closeAccess(routerId: string, actorId: string) {
    return this.eventLog.guard({ action: AuditAction.DISCONNECT, entityType: 'Router', entityId: routerId, actor: { userId: actorId } }, () => this.closeAccessInner(routerId, actorId));
  }

  private async closeAccessInner(routerId: string, actorId: string) {
    const tenantId = getTenantContext()?.tenantId;
    const peer = await this.prisma.remotePeer.findFirst({ where: { routerId } });
    if (!peer) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.REMOTE_ACCESS_NOT_FOUND, 'Aucun accès à distance actif pour ce routeur.');

    try {
      await this.wg.removeDnat(peer.wgIp, peer.allocatedPort, {
        webfigPort: peer.webfigPort,
        sshPort: peer.sshPort,
        winboxPort: peer.winboxPort,
      }, peer.accessSourceIp);
    } catch (err) {
      // La base prime : le reconciler purgera les règles résiduelles au prochain cycle.
      this.logger.warn(`Close access: iptables removal failed (reconciler will prune): ${err instanceof Error ? err.message : err}`);
    }
    // Ferme aussi la session tunnel (GOAWAY + socket) et la marque en base.
    this.tunnelRegistry.closeByPeer(peer.id, RemoteTunnelCloseReason.CLOSED_BY_USER);
    await this.tunnel.revokeOpenSessions(peer.id, RemoteTunnelCloseReason.CLOSED_BY_USER);
    await this.prisma.remotePeer.update({
      where: { id: peer.id },
      data: { accessOpenUntil: null, accessSourceIp: null },
    });
    await this.audit(tenantId, actorId, AuditAction.DISCONNECT, routerId, {});
    return { closed: true };
  }

  private buildAccessUrls(allocatedPort: number) {
    const vpsIp = this.wg.vpsPublicIp;
    if (!vpsIp) return null;
    return {
      webfig: { url: `http://${vpsIp}:${allocatedPort}`, port: allocatedPort },
      ssh: {
        host: vpsIp,
        port: allocatedPort + SSH_PORT_OFFSET,
        command: `ssh admin@${vpsIp} -p ${allocatedPort + SSH_PORT_OFFSET}`,
      },
      winbox: {
        host: vpsIp,
        port: allocatedPort + WINBOX_PORT_OFFSET,
        address: `${vpsIp}:${allocatedPort + WINBOX_PORT_OFFSET}`,
      },
    };
  }

  /**
   * `addPeer` a échoué : annule la réservation (peer neuf supprimé, peer révoqué
   * remis dans son état d'origine) pour ne pas laisser un PENDING sans peer WG.
   * Best-effort : en cas d'échec, l'expiration des PENDING (reconciler) prend le relais.
   */
  /**
   * Transaction de réservation sous verrou de provisionnement. Un conflit
   * d'unicité (wgIp/port/routerId écrits hors de ce verrou) devient un 409
   * au lieu d'une 500.
   */
  private async reserve<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(${PROVISION_LOCK_KEY}::bigint)`);
        return fn(tx);
      // Le verrou est global : sous charge, l'attente dépasse vite les 2 s / 5 s
      // par défaut de Prisma.
      }, { maxWait: 10_000, timeout: 15_000 });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.REMOTE_ACCESS_ALREADY_ACTIVE, 'Un provisionnement est déjà en cours pour ce routeur.');
      }
      // P2028 : transaction expirée en attendant le verrou → erreur métier rejouable.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2028') {
        throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_PROVISION_FAILED, 'Le provisionnement est momentanément saturé. Réessayez dans quelques instants.');
      }
      throw err;
    }
  }

  private async releaseReservation(
    routerId: string,
    wgPublicKey: string,
    previous: RemotePeer | null,
  ): Promise<void> {
    try {
      if (previous) {
        await this.prisma.remotePeer.update({
          where: { id: previous.id },
          data: {
            wgPublicKey: previous.wgPublicKey,
            serverPublicKey: previous.serverPublicKey,
            endpoint: previous.endpoint,
            status: previous.status,
            provisionedAt: previous.provisionedAt,
            revokedAt: previous.revokedAt,
            accessOpenUntil: previous.accessOpenUntil,
            accessSourceIp: previous.accessSourceIp,
            webfigPort: previous.webfigPort,
            sshPort: previous.sshPort,
            winboxPort: previous.winboxPort,
          },
        });
      } else {
        await this.prisma.remotePeer.deleteMany({ where: { routerId, wgPublicKey } });
      }
    } catch (err) {
      this.logger.warn(`Provision reservation rollback failed for router ${routerId}: ${err instanceof Error ? err.message : err}`);
    }
  }

  /**
   * Allocates the next free tunnel IP and DNAT port across ALL tenants.
   * Uses a raw query to bypass the tenant middleware (global uniqueness).
   * Doit s'exécuter sous le verrou de provisionnement (cf. provisionInner).
   */
  private async allocate(tx: Prisma.TransactionClient): Promise<{ wgIp: string; allocatedPort: number }> {
    const rows = await tx.$queryRaw<
      { wgIp: string; allocatedPort: number }[]
    >(Prisma.sql`SELECT "wgIp", "allocatedPort" FROM "RemotePeer"`);

    const subnet = this.config.get('WG_SUBNET_BASE', { infer: true });
    const [network, prefixStr] = subnet.split('/');
    const prefix = Number.parseInt(prefixStr, 10);
    const baseInt = ipToInt(network);
    const maxHost = 2 ** (32 - prefix) - 2; // exclude network + broadcast

    const usedHosts = new Set(
      rows.map((r) => (ipToInt(r.wgIp) - baseInt) >>> 0),
    );
    let host = 2; // .1 reserved for the server
    while (host <= maxHost && usedHosts.has(host)) host += 1;
    if (host > maxHost) {
      throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_PROVISION_FAILED, "Impossible d'activer la gestion à distance pour le moment. Réessayez plus tard.");
    }
    const wgIp = intToIp((baseInt + host) >>> 0);

    const portMin = this.config.get('WG_PORT_MIN', { infer: true });
    const portMax = this.config.get('WG_PORT_MAX', { infer: true });
    const usedPorts = new Set(rows.map((r) => r.allocatedPort));
    let port = portMin;
    while (port <= portMax && usedPorts.has(port)) port += 1;
    if (port > portMax) {
      throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_PROVISION_FAILED, "Impossible d'activer la gestion à distance pour le moment. Réessayez plus tard.");
    }

    return { wgIp, allocatedPort: port };
  }

  private audit(
    tenantId: string | undefined,
    userId: string,
    action: AuditAction,
    routerId: string,
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    return this.eventLog.success(action, 'Router', routerId, metadata, { tenantId, userId });
  }
}

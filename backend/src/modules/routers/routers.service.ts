import {
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { EventLogService, describeFailure } from '../events/event-log.service';
import { AuditAction, ManagementMode, Prisma, RemotePeer, RemotePeerStatus, RemoteTunnelCloseReason, TicketOrderStatus } from '@prisma/client';
import { TunnelSessionRegistry } from '../remote-access/tunnel/tunnel-session.registry';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { getTenantContext } from '../../common/context/tenant-context';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { WireGuardService } from '../../common/wireguard/wireguard.service';
import { ClientEventDto, CreateRouterDto, UpdateRouterDto } from './dto/router.schemas';
import { TicketTemplateDto } from './dto/ticket-template.schemas';
import { RouterLinkService, type RouterRemovalRadiusPlan } from '../radius/router-link.service';
import { VAULT_DIR } from '../vouchers/ticket-vault.service';
import { withRouterOsApi } from '../../common/routeros/routeros-api.client';
import { disableHotspotRadius, profileNameForServer, HS_SERVER } from '../../common/routeros/hotspot.ops';

const ROUTEROS_API_PORT = 8728;
const DEVICE_TIMEOUT_MS = 8_000;
import { RouterGatewayService } from '../router-gateway/router-gateway.service';

// credEncrypted n'est jamais renvoyé : `toPublic` le remplace par `hasCredentials`.
const ROUTER_PUBLIC = {
  credEncrypted: true,
  id: true,
  identity: true,
  alias: true,
  model: true,
  localAddress: true,
  mode: true,
  health: true,
  lastHeartbeat: true,
  lastSyncAt: true,
  lastSyncError: true,
  syncFailCount: true,
  ticketTemplate: true,
  pushNotifications: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RouterSelect;

type RouterRow = Prisma.RouterGetPayload<{ select: typeof ROUTER_PUBLIC }>;

// Espace de clés du verrou advisory du quota de routeurs (2e clé = hash du tenant).
const ROUTER_QUOTA_LOCK_NS = 7_410_002;

function toPublic(row: RouterRow) {
  const { credEncrypted, ...rest } = row;
  return { ...rest, hasCredentials: Boolean(credEncrypted) };
}

@Injectable()
export class RoutersService {
  private readonly logger = new Logger(RoutersService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly subscriptions: SubscriptionsService,
    private readonly wg: WireGuardService,
    private readonly eventLog: EventLogService,
    private readonly tunnelRegistry: TunnelSessionRegistry,
    private readonly routerLinks: RouterLinkService,
    private readonly gateway: RouterGatewayService,
  ) {}

  // `routerLimit` was computed in the entitlement (subscriptions.service.ts)
  // and exposed to the app, but never enforced server-side — a tenant could
  // create unlimited routers regardless of their tier.
  private async assertRouterLimit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    routerLimit: number,
  ): Promise<void> {
    const count = await tx.router.count({
      where: { tenantId, deletedAt: null },
    });
    if (count >= routerLimit) {
      throw new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.ROUTER_LIMIT_REACHED,
        `Votre formule autorise ${routerLimit} routeur${routerLimit > 1 ? 's' : ''}. Passez à une formule supérieure pour en ajouter.`,
        { limit: routerLimit, used: count },
      );
    }
  }

  create(dto: CreateRouterDto) {
    return this.eventLog.track(
      {
        action: AuditAction.CREATE,
        entityType: 'Router',
        metadata: { identity: dto.identity, mode: ManagementMode.LOCAL },
      },
      () => this.createRouter(dto),
      (router) => ({ entityId: router.id }),
    );
  }

  private async createRouter(dto: CreateRouterDto) {
    const tenantId = getTenantContext()?.tenantId;
    if (!tenantId) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.TENANT_CONTEXT_MISSING, 'Contexte tenant manquant');
    }
    const { routerLimit } = await this.subscriptions.getEntitlement(tenantId);
    const credEncrypted = dto.credentials
      ? this.crypto.encrypt(JSON.stringify(dto.credentials))
      : null;

    // Un ancien routeur soft-deleted de même identité est invisible pour le
    // tenant mais occupe toujours la contrainte d'unicité (tenantId, identity) :
    // on le purge pour que le nouveau puisse être créé.
    const stale = await this.prisma.router.findFirst({
      where: { identity: dto.identity, tenantId, deletedAt: { not: null } },
      select: { id: true },
    });
    if (stale) await this.hardCleanup(stale.id);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        if (routerLimit !== null) {
          // Verrou par tenant jusqu'au COMMIT : deux créations simultanées ne
          // peuvent plus compter le même total et dépasser la formule.
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(${ROUTER_QUOTA_LOCK_NS}::int, hashtext(${tenantId}))`,
          );
          await this.assertRouterLimit(tx, tenantId, routerLimit);
        }
        // `dto.mode` est ignoré : un routeur naît LOCAL, seul le provisionnement
        // de l'accès distant (activate/revoke) le fait passer en REMOTE.
        return tx.router.create({
          data: {
            identity: dto.identity,
            alias: dto.alias,
            model: dto.model,
            localAddress: dto.localAddress,
            credEncrypted: credEncrypted ?? undefined,
          } as Prisma.RouterCreateInput,
          select: ROUTER_PUBLIC,
        });
      });
      return toPublic(created);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.ROUTER_DUPLICATE_IDENTITY, 'Un routeur avec cette identité existe déjà.');
      }
      throw e;
    }
  }

  async findAll() {
    const rows = await this.prisma.router.findMany({
      where: { deletedAt: null },
      select: ROUTER_PUBLIC,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toPublic);
  }

  /** Trace d'une action faite par l'app directement sur le LAN (invisible du serveur). */
  async recordClientEvent(id: string, dto: ClientEventDto) {
    await this.findOne(id);
    const isDiagnostic = dto.kind === 'REBOOT' || dto.kind === 'HOTSPOT_RESET';
    const action =
      dto.kind === 'REBOOT'
        ? AuditAction.REBOOT
        : dto.kind === 'HOTSPOT_RESET'
          ? AuditAction.DIAGNOSE
          : AuditAction.CONNECT;
    await this.eventLog.emit({
      action,
      entityType: isDiagnostic ? 'Diagnostic' : 'Router',
      entityId: id,
      outcome: dto.outcome,
      metadata: {
        source: 'app',
        via: 'lan',
        kind: dto.kind,
        ...(dto.errorCode ? { errorCode: dto.errorCode } : {}),
        ...(dto.message ? { error: dto.message } : {}),
      },
    });
    return { recorded: true };
  }

  async findOne(id: string) {
    const router = await this.prisma.router.findFirst({
      where: { id, deletedAt: null },
      select: ROUTER_PUBLIC,
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');
    return toPublic(router);
  }

  async update(id: string, dto: UpdateRouterDto) {
    await this.findOne(id); // ownership + existence (404 if cross-tenant)

    const data: Prisma.RouterUpdateInput = {};
    if (dto.alias !== undefined) data.alias = dto.alias;
    if (dto.model !== undefined) data.model = dto.model;
    if (dto.localAddress !== undefined) data.localAddress = dto.localAddress;
    // `dto.mode` ignoré (cf. createRouter) : le basculer ici désynchroniserait le
    // routeur de son RemotePeer et retirerait son NAS de clients.conf.
    if (dto.credentials !== undefined) {
      data.credEncrypted = dto.credentials
        ? this.crypto.encrypt(JSON.stringify(dto.credentials))
        : null;
    }
    if (dto.pushNotifications !== undefined) data.pushNotifications = dto.pushNotifications;

    // Middleware rewrites update→updateMany (tenant-scoped); no select here.
    await this.prisma.router.update({ where: { id }, data });
    return this.findOne(id);
  }

  async updateTicketTemplate(id: string, dto: TicketTemplateDto) {
    await this.findOne(id); // ownership + existence (404 if cross-tenant)
    await this.prisma.router.update({
      where: { id },
      data: { ticketTemplate: dto as Prisma.InputJsonValue },
    });
    return this.findOne(id);
  }

  /**
   * Secret en clair destiné à la restauration LAN d'un ADMIN (voir contrôleur).
   * Tenant filtré explicitement (le middleware Prisma est contourné pour SUPER_ADMIN).
   * Chaque lecture réussie est auditée ; l'audit ne contient jamais le secret.
   * Routeur sans identifiants → `null` (état normal, pas une erreur).
   */
  async getCredentials(id: string) {
    const tenantId = getTenantContext()?.tenantId;
    const router = tenantId
      ? await this.prisma.router.findFirst({
          where: { id, tenantId, deletedAt: null },
          select: { id: true, credEncrypted: true, localAddress: true },
        })
      : null;
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable.');
    if (!router.credEncrypted) return null;
    const creds = JSON.parse(this.crypto.decrypt(router.credEncrypted)) as {
      username: string;
      password: string;
    };
    await this.eventLog.emit({
      action: AuditAction.DOWNLOAD,
      entityType: 'Router',
      entityId: id,
      outcome: 'SUCCESS',
      metadata: { purpose: 'lan-credentials-restore' },
    });
    return {
      username: creds.username,
      password: creds.password,
      host: router.localAddress ?? null,
    };
  }

  /**
   * Nom d'utilisateur SEUL (jamais le mot de passe) pour préremplir un
   * formulaire côté console web. Ne déchiffre que pour extraire `username`, ne
   * renvoie aucun secret et n'écrit aucun audit DOWNLOAD.
   */
  async getCredentialUsername(id: string): Promise<{ username: string } | null> {
    const tenantId = getTenantContext()?.tenantId;
    const router = tenantId
      ? await this.prisma.router.findFirst({
          where: { id, tenantId, deletedAt: null },
          select: { id: true, credEncrypted: true },
        })
      : null;
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable.');
    if (!router.credEncrypted) return null;
    const creds = JSON.parse(this.crypto.decrypt(router.credEncrypted)) as { username: string };
    return { username: creds.username };
  }

  remove(id: string) {
    return this.eventLog.track(
      { action: AuditAction.DELETE, entityType: 'Router', entityId: id },
      async () => {
        await this.findOne(id);
        await this.assertNoLiveOrders(id);
        await this.hardCleanup(id);
        return { deleted: true };
      },
    );
  }

  /**
   * Suppression définitive d'un routeur par le SUPER_ADMIN, qui agit hors du
   * tenant propriétaire. Vérifie l'appartenance pour qu'un id de routeur d'un
   * autre compte ne puisse pas être supprimé via l'URL.
   */
  async removeForAdmin(tenantId: string, routerId: string) {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');
    return this.eventLog.track(
      { action: AuditAction.DELETE, entityType: 'Router', entityId: routerId, metadata: { tenantId, via: 'admin' } },
      async () => {
        await this.hardCleanup(routerId);
        return { deleted: true };
      },
    );
  }

  /** Peers d'accès distant d'un tenant, à relever AVANT la purge de ses lignes. */
  listTenantRemotePeers(tenantId: string): Promise<RemotePeer[]> {
    return this.prisma.remotePeer.findMany({ where: { tenantId } });
  }

  /**
   * Coupe l'accès distant (tunnel, peer WireGuard, DNAT) des peers fournis, sans
   * toucher à la base : utilisable après la suppression de leurs lignes (cf.
   * purgeTenant). Best-effort : un échec est journalisé puis ignoré.
   */
  async teardownRemotePeers(peers: RemotePeer[]): Promise<void> {
    for (const peer of peers) {
      await this.teardownPeerWireguard(peer);
    }
  }

  /** Ferme le tunnel, retire le peer WireGuard et ses DNAT. Best-effort : échec loggé, on continue. */
  private async teardownPeerWireguard(peer: RemotePeer): Promise<void> {
    this.tunnelRegistry.closeByPeer(peer.id, RemoteTunnelCloseReason.REVOKED);
    try {
      await this.wg.removePeer(peer.wgPublicKey);
      await this.wg.removeDnat(peer.wgIp, peer.allocatedPort, {
        webfigPort: peer.webfigPort,
        sshPort: peer.sshPort,
        winboxPort: peer.winboxPort,
      }, peer.accessSourceIp);
    } catch (err) {
      this.logger.warn(`WireGuard cleanup failed (proceeding): ${err instanceof Error ? err.message : err}`);
      await this.eventLog.warning(AuditAction.DELETE, 'Router', peer.routerId, {
        ...describeFailure(err),
        errorCode: ErrorCode.WG_PEER_REMOVAL_FAILED,
      });
    }
  }

  /**
   * Un acheteur en train de payer, ou qui a payé sans avoir encore reçu son
   * ticket, perdrait toute trace de sa commande avec le routeur : la suppression
   * attend que ces commandes soient réglées. Le SUPER_ADMIN n'est pas retenu
   * (removeForAdmin) : c'est la voie du support pour un cas bloqué.
   */
  private async assertNoLiveOrders(routerId: string): Promise<void> {
    const live = await this.prisma.ticketOrder.count({
      where: {
        routerId,
        OR: [
          { status: TicketOrderStatus.PAID },
          { status: TicketOrderStatus.PENDING, providerPaymentId: { not: null } },
        ],
      },
    });
    if (live > 0) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.ROUTER_HAS_PENDING_ORDERS,
        'Des achats en ligne sont en cours sur ce routeur. Fermez son portail de vente et réessayez dans 30 minutes ; si un ticket payé reste à livrer, contactez le support.',
        { liveOrders: live },
      );
    }
  }

  /**
   * Full hard delete: every DB row tied to this router, then its live-cache
   * entry, its hotspot RADIUS delegation, its WG peer + DNAT, its archived
   * ticket PDFs and its RADIUS NAS entry. Shared by remove(), removeForAdmin()
   * and create() (stale soft-deleted cleanup).
   *
   * La base est validée AVANT tout effet système : si la transaction échoue, le
   * routeur garde son tunnel, son RADIUS, et reste entièrement fonctionnel. Tout
   * ce qu'il faut pour joindre l'appareil ensuite (peer, identifiants) est donc
   * relevé avant. Après le commit, les nettoyages sont best-effort (le
   * reconciler WireGuard élague un peer resté sur l'interface).
   */
  private async hardCleanup(routerId: string): Promise<void> {
    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId },
    });
    const router = await this.prisma.router.findFirst({
      where: { id: routerId },
      select: { credEncrypted: true },
    });
    const radiusPlan = await this.planRadiusRemoval(routerId);

    const vaultPaths = await this.prisma.$transaction(
      async (tx) => {
        // Verrous de ligne sur les parents : une insertion concurrente d'enfant
        // (session RADIUS, session tunnel, télémétrie, PDF archivé…) prend un
        // FOR KEY SHARE sur son parent et attend donc ce COMMIT, au lieu de
        // s'intercaler entre deux deleteMany et de faire échouer la suppression
        // sur une FK RESTRICT.
        await tx.$queryRaw`SELECT 1 FROM "Router" WHERE "id" = ${routerId} FOR UPDATE`;
        if (peer) await tx.$queryRaw`SELECT 1 FROM "RemotePeer" WHERE "id" = ${peer.id} FOR UPDATE`;
        await tx.$queryRaw`SELECT count(*) FROM (SELECT 1 FROM "Voucher" WHERE "routerId" = ${routerId} FOR UPDATE) locked`;
        await tx.$queryRaw`SELECT count(*) FROM (SELECT 1 FROM "VoucherBatch" WHERE "routerId" = ${routerId} FOR UPDATE) locked`;

        // FK RESTRICT : ces enfants référencent routerId et bloqueraient le
        // delete du routeur ou de son peer s'ils subsistaient.
        await tx.routerLinkMember.deleteMany({ where: { routerId } });
        await tx.ticketVerifierAssignment.deleteMany({ where: { routerId } });
        // Un voucher de lien émis ici peut avoir ouvert des sessions sur un AUTRE
        // routeur du lien : elles référencent le voucher (FK RESTRICT) et doivent
        // partir avec lui.
        await tx.session.deleteMany({
          where: { OR: [{ routerId }, { voucher: { routerId } }] },
        });
        // FK RESTRICT vers Router et Plan : les commandes en ligne partent avec le routeur
        // (remove() a déjà refusé s'il en restait une payée ou en cours de paiement).
        await tx.ticketOrder.deleteMany({ where: { routerId } });
        await tx.voucher.deleteMany({ where: { routerId } });
        // FK RESTRICT : les PDF archivés référencent leur lot.
        const vaults = await tx.ticketVault.findMany({
          where: { batch: { routerId } },
          select: { storagePath: true },
        });
        await tx.ticketVault.deleteMany({ where: { batch: { routerId } } });
        await tx.voucherBatch.deleteMany({ where: { routerId } });
        await tx.plan.deleteMany({ where: { routerId } });
        await tx.notification.deleteMany({ where: { routerId } });
        await tx.routerTelemetry.deleteMany({ where: { routerId } });
        // FK RESTRICT : purger les sessions tunnel avant de supprimer le peer.
        if (peer) await tx.remoteTunnelSession.deleteMany({ where: { peerId: peer.id } });
        if (peer) await tx.remotePeer.delete({ where: { id: peer.id } });
        await tx.router.delete({ where: { id: routerId } });
        return vaults.map((v) => v.storagePath);
      },
      // Attente des verrous + gros volumes de tickets : le défaut (5 s) est trop court.
      { maxWait: 10_000, timeout: 60_000 },
    );

    this.gateway.forget(routerId);
    if (radiusPlan.disableOnDevice && peer?.status === RemotePeerStatus.ACTIVE && router?.credEncrypted) {
      await this.disableHotspotRadiusOnDevice(routerId, peer.wgIp, router.credEncrypted);
    }
    if (peer) await this.teardownPeerWireguard(peer);
    await this.removeVaultFiles(routerId, vaultPaths);
    await this.syncRadius(routerId, radiusPlan);
  }

  private async planRadiusRemoval(routerId: string): Promise<RouterRemovalRadiusPlan> {
    try {
      return await this.routerLinks.planRouterRemoval(routerId);
    } catch (err) {
      this.logger.warn(`RADIUS removal plan failed for router ${routerId} (proceeding): ${err instanceof Error ? err.message : err}`);
      // Dans le doute, on resynchronise clients.conf après la suppression.
      return { needsSync: true, activeLinkIds: [], disableOnDevice: false };
    }
  }

  /**
   * Coupe use-radius sur l'appareil via le tunnel encore monté, pour que son
   * hotspot ne reste pas pointé vers un serveur RADIUS qui ne le connaît plus.
   * Les lignes du routeur n'existent plus : on parle à l'appareil directement
   * avec le peer et les identifiants relevés avant. Best-effort.
   */
  private async disableHotspotRadiusOnDevice(routerId: string, wgIp: string, credEncrypted: string): Promise<void> {
    try {
      const creds = JSON.parse(this.crypto.decrypt(credEncrypted)) as { username: string; password: string };
      await withRouterOsApi(
        { host: wgIp, port: ROUTEROS_API_PORT, username: creds.username, password: creds.password, timeoutMs: DEVICE_TIMEOUT_MS },
        async (c) => {
          const profile = await profileNameForServer(c, HS_SERVER);
          await disableHotspotRadius(c, profile);
        },
      );
    } catch (err) {
      this.logger.warn(`Hotspot RADIUS disable failed on removed router ${routerId}: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async syncRadius(routerId: string, plan: RouterRemovalRadiusPlan): Promise<void> {
    try {
      await this.routerLinks.syncAfterRouterRemoval(plan);
    } catch (err) {
      this.logger.warn(`RADIUS sync failed after removing router ${routerId}: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Supprime les PDF archivés du routeur. Best-effort, jamais hors du coffre. */
  private async removeVaultFiles(routerId: string, storagePaths: string[]): Promise<void> {
    const vaultRoot = resolve(process.cwd(), VAULT_DIR) + sep;
    for (const storagePath of storagePaths) {
      const absPath = resolve(process.cwd(), storagePath);
      if (!absPath.startsWith(vaultRoot)) continue;
      try {
        await rm(absPath, { force: true });
      } catch (err) {
        this.logger.warn(`Vault file cleanup failed for router ${routerId}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
}

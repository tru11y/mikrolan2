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
import { AuditAction, ManagementMode, Prisma, RemotePeer, RemoteTunnelCloseReason } from '@prisma/client';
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
  ) {}

  // Remote (cloud + WireGuard) management requires a paid plan.
  private async assertRemoteAllowed(mode?: ManagementMode): Promise<void> {
    if (mode !== ManagementMode.REMOTE) return;
    const tenantId = getTenantContext()?.tenantId;
    if (!tenantId || !(await this.subscriptions.isRemoteAllowed(tenantId))) {
      throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.SUBSCRIPTION_TIER_INSUFFICIENT, 'La gestion à distance nécessite un abonnement payant actif.');
    }
  }

  // `routerLimit` was computed in the entitlement (subscriptions.service.ts)
  // and exposed to the app, but never enforced server-side — a tenant could
  // create unlimited routers regardless of their tier. `null` = unlimited.
  private async assertRouterLimit(tenantId: string): Promise<void> {
    const entitlement = await this.subscriptions.getEntitlement(tenantId);
    if (entitlement.routerLimit === null) return;
    const count = await this.prisma.router.count({
      where: { tenantId, deletedAt: null },
    });
    if (count >= entitlement.routerLimit) {
      throw new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.ROUTER_LIMIT_REACHED,
        `Votre formule autorise ${entitlement.routerLimit} routeur${entitlement.routerLimit > 1 ? 's' : ''}. Passez à une formule supérieure pour en ajouter.`,
        { limit: entitlement.routerLimit, used: count },
      );
    }
  }

  create(dto: CreateRouterDto) {
    return this.eventLog.track(
      {
        action: AuditAction.CREATE,
        entityType: 'Router',
        metadata: { identity: dto.identity, mode: dto.mode ?? 'LOCAL' },
      },
      () => this.createRouter(dto),
      (router) => ({ entityId: router.id }),
    );
  }

  private async createRouter(dto: CreateRouterDto) {
    await this.assertRemoteAllowed(dto.mode);
    const tenantId = getTenantContext()?.tenantId;
    if (tenantId) await this.assertRouterLimit(tenantId);
    const credEncrypted = dto.credentials
      ? this.crypto.encrypt(JSON.stringify(dto.credentials))
      : null;

    // If a soft-deleted router with the same identity exists, hard-delete it
    // and all its data so the new one goes through the full onboarding process.
    // Filtered explicitly by tenantId rather than relying solely on the Prisma
    // middleware, which is skipped for SUPER_ADMIN — without this a platform
    // admin creating a router could hard-delete another tenant's data.
    const soft = await this.prisma.router.findFirst({
      where: { identity: dto.identity, tenantId, deletedAt: { not: null } },
      select: { id: true },
    });
    if (soft) {
      await this.hardCleanup(soft.id);
    }

    try {
      const created = await this.prisma.router.create({
        data: {
          identity: dto.identity,
          alias: dto.alias,
          model: dto.model,
          localAddress: dto.localAddress,
          mode: dto.mode,
          credEncrypted: credEncrypted ?? undefined,
        } as Prisma.RouterCreateInput,
        select: ROUTER_PUBLIC,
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
    await this.assertRemoteAllowed(dto.mode);

    const data: Prisma.RouterUpdateInput = {};
    if (dto.alias !== undefined) data.alias = dto.alias;
    if (dto.model !== undefined) data.model = dto.model;
    if (dto.localAddress !== undefined) data.localAddress = dto.localAddress;
    if (dto.mode !== undefined) data.mode = dto.mode;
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

  remove(id: string) {
    return this.eventLog.track(
      { action: AuditAction.DELETE, entityType: 'Router', entityId: id },
      async () => {
        await this.findOne(id);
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

  /**
   * Coupe l'accès distant (peer WireGuard + DNAT) de tous les routeurs d'un
   * tenant, sans toucher à la base. Best-effort : un échec est journalisé puis
   * ignoré pour ne pas bloquer la purge du compte (cf. purgeTenant).
   */
  async teardownTenantRemoteAccess(tenantId: string): Promise<void> {
    const peers = await this.prisma.remotePeer.findMany({ where: { tenantId } });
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
   * Full hard delete: every DB row tied to this router, then its WG peer + DNAT,
   * its archived ticket PDFs and its RADIUS NAS entry. Shared by remove() and
   * create() (stale soft-deleted cleanup).
   *
   * La base est validée AVANT tout effet système : si la transaction échoue, le
   * routeur garde son tunnel et reste entièrement fonctionnel. Après le commit,
   * les nettoyages sont best-effort (le reconciler WireGuard élague un peer resté
   * sur l'interface). Seule exception : use-radius est coupé sur l'appareil
   * avant, car il faut encore le tunnel et les identifiants pour le joindre.
   */
  private async hardCleanup(routerId: string): Promise<void> {
    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId },
    });
    const radiusPlan = await this.detachRadius(routerId);

    const vaultPaths = await this.prisma.$transaction(async (tx) => {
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
    });

    if (peer) await this.teardownPeerWireguard(peer);
    await this.removeVaultFiles(routerId, vaultPaths);
    if (radiusPlan) await this.syncRadius(routerId, radiusPlan);
  }

  private async detachRadius(routerId: string): Promise<RouterRemovalRadiusPlan | null> {
    try {
      return await this.routerLinks.detachRouterBeforeRemoval(routerId);
    } catch (err) {
      this.logger.warn(`RADIUS detach failed for router ${routerId} (proceeding): ${err instanceof Error ? err.message : err}`);
      // Dans le doute, on resynchronise clients.conf après la suppression.
      return { needsSync: true, activeLinkIds: [] };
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

import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import {
  AuditAction,
  ManagementMode,
  Prisma,
  RouterLinkAuthMode,
  RouterLinkStatus,
  SessionStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { RadiusClientsSyncService } from './radius-clients-sync.service';
import { AlertService } from '../alerting/alert.service';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { EventLogService } from '../events/event-log.service';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import type { AppConfig } from '../../config/configuration';
import {
  disableHotspotRadius,
  ensureHotspotUsesRadius,
  ensureRadiusClient,
  ensureRadiusIncoming,
  hotspotProfileUsesRadius,
  profileNameForServer,
  HS_SERVER,
} from '../../common/routeros/hotspot.ops';
import {
  RouterLinkMemberState,
  assertTransition,
  routerLinkMemberState,
} from './router-link.state';

/**
 * Dérive l'IP du serveur RADIUS (= gateway WireGuard, premier host du
 * WG_SUBNET_BASE, p. ex. 10.20.0.1 pour 10.20.0.0/24) : c'est l'adresse que le
 * NAS doit cibler comme client RADIUS, le VPS étant le seul point joignable via
 * le tunnel. Logique alignée sur l'allocation d'IP de remote-access.service.
 */
export function deriveWgServerIp(subnetBase: string): string {
  const [network] = subnetBase.split('/');
  const baseInt =
    network.split('.').reduce((acc, oct) => (acc << 8) + Number.parseInt(oct, 10), 0) >>> 0;
  const serverInt = (baseInt + 1) >>> 0; // .1 réservé au serveur
  return [24, 16, 8, 0].map((s) => (serverInt >>> s) & 255).join('.');
}

/** Projection publique d'un lien : aucun secret (radiusSecretEncrypted vit sur Router, jamais exposé ici). */
const ROUTER_LINK_SELECT = {
  id: true,
  name: true,
  slug: true,
  status: true,
  authMode: true,
  linkQuotaBytes: true,
  createdAt: true,
  updatedAt: true,
  routers: {
    select: {
      routerId: true,
      radiusReadyAt: true,
      router: { select: { identity: true, alias: true, mode: true } },
    },
  },
} satisfies Prisma.RouterLinkSelect;

type RouterLinkRow = Prisma.RouterLinkGetPayload<{
  select: typeof ROUTER_LINK_SELECT;
}>;

/**
 * Projection publique : `linkQuotaBytes` (BigInt, non sérialisable en JSON) est
 * exposé en `linkQuotaMb` (Mo, entier). Null = quota partagé illimité.
 */
export type RouterLinkView = Omit<RouterLinkRow, 'linkQuotaBytes'> & {
  linkQuotaMb: number | null;
};

const MB = 1024 * 1024;

function bytesToMb(bytes: bigint | null): number | null {
  return bytes == null ? null : Number(bytes / BigInt(MB));
}

function mbToBytes(mb: number | null): bigint | null {
  return mb === null ? null : BigInt(mb) * BigInt(MB);
}

function toView(row: RouterLinkRow): RouterLinkView {
  const { linkQuotaBytes, ...rest } = row;
  return { ...rest, linkQuotaMb: bytesToMb(linkQuotaBytes) };
}

function slugify(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'lien'
  );
}

export interface RouterRemovalRadiusPlan {
  needsSync: boolean;
  activeLinkIds: string[];
  /** use-radius à couper sur l'appareil (membre REMOTE d'un lien RADIUS actif). */
  disableOnDevice: boolean;
}

@Injectable()
export class RouterLinkService {
  private readonly logger = new Logger(RouterLinkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly remote: RemoteRouterService,
    private readonly crypto: CryptoService,
    private readonly eventLog: EventLogService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly subscriptions: SubscriptionsService,
    private readonly clientsSync: RadiusClientsSyncService,
    private readonly alerts: AlertService,
  ) {}

  private wgServerIp(): string {
    return deriveWgServerIp(this.config.get('WG_SUBNET_BASE', { infer: true }));
  }

  // ─── CRUD des liens (isolation tenant explicite) ────────────────────────
  // RouterLink / RouterLinkMember ne sont PAS couverts par le middleware Prisma
  // (hors TENANT_MODELS) : chaque requête porte tenantId à la main, dans les
  // deux sens (where en lecture, data en écriture).

  async createLink(
    tenantId: string,
    actorId: string,
    dto: {
      name: string;
      authMode: RouterLinkAuthMode;
      routerIds: string[];
      linkQuotaMb?: number | null;
    },
  ): Promise<RouterLinkView> {
    await this.subscriptions.assertRouterLinking(tenantId);
    const uniqueRouterIds = [...new Set(dto.routerIds)];
    await this.assertRoutersOwned(uniqueRouterIds);
    if (dto.authMode === RouterLinkAuthMode.RADIUS) {
      for (const routerId of uniqueRouterIds) {
        await this.assertRouterAllowedInRadiusLink(routerId);
      }
    }

    const slug = await this.uniqueSlug(tenantId, slugify(dto.name));
    const link = await this.prisma.routerLink.create({
      data: {
        tenantId,
        name: dto.name,
        slug,
        authMode: dto.authMode,
        linkQuotaBytes: mbToBytes(dto.linkQuotaMb ?? null),
        routers: {
          create: uniqueRouterIds.map((routerId) => ({ tenantId, routerId })),
        },
      },
      select: ROUTER_LINK_SELECT,
    });

    await this.eventLog.success(
      AuditAction.CREATE,
      'RouterLink',
      link.id,
      { authMode: dto.authMode, routerIds: uniqueRouterIds },
      { tenantId, userId: actorId },
    );
    return toView(link);
  }

  /** Renomme un lien (name + slug recalculé), tenant-scopé. N'affecte ni l'état RADIUS ni les membres. */
  async renameLink(
    tenantId: string,
    actorId: string,
    id: string,
    name: string,
  ): Promise<RouterLinkView> {
    await this.assertOwnLink(tenantId, id);
    const slug = await this.uniqueSlug(tenantId, slugify(name));
    await this.prisma.routerLink.updateMany({
      where: { id, tenantId },
      data: { name, slug },
    });
    await this.eventLog.success(
      AuditAction.UPDATE,
      'RouterLink',
      id,
      { op: 'rename', name },
      { tenantId, userId: actorId },
    );
    return this.getLink(tenantId, id);
  }

  async listLinks(tenantId: string): Promise<RouterLinkView[]> {
    const links = await this.prisma.routerLink.findMany({
      // Les liens archivés (supprimés) sont masqués de la liste active.
      where: { tenantId, status: { not: RouterLinkStatus.ARCHIVED } },
      select: ROUTER_LINK_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return links.map(toView);
  }

  async getLink(tenantId: string, id: string): Promise<RouterLinkView> {
    const link = await this.prisma.routerLink.findFirst({
      where: { id, tenantId },
      select: ROUTER_LINK_SELECT,
    });
    if (!link) throw this.linkNotFound();
    return toView(link);
  }

  /**
   * Définit (ou efface, null = illimité) le quota DATA partagé du lien, exprimé
   * en Mo côté API et converti en octets. Tenant-scopé. L'enforcement se fait en
   * authz RADIUS (radius.service) : la conso partagée = somme des octets de TOUS
   * les vouchers du lien.
   */
  async setQuota(
    tenantId: string,
    actorId: string,
    id: string,
    linkQuotaMb: number | null,
  ): Promise<RouterLinkView> {
    await this.assertOwnLink(tenantId, id);
    await this.prisma.routerLink.updateMany({
      where: { id, tenantId },
      data: { linkQuotaBytes: mbToBytes(linkQuotaMb) },
    });
    await this.eventLog.success(
      AuditAction.UPDATE,
      'RouterLink',
      id,
      { op: 'setQuota', linkQuotaMb },
      { tenantId, userId: actorId },
    );
    return this.getLink(tenantId, id);
  }

  /**
   * Conso partagée d'un lien (lecture) : octets cumulés de toutes les sessions de
   * tous les vouchers du lien, quota partagé (si défini) et nombre de sessions
   * ACTIVE. Agrégats SQL (pas de N+1). BigInt sérialisé en string. Tenant-scopé.
   */
  async getUsage(
    tenantId: string,
    id: string,
  ): Promise<{ usedBytes: string; quotaBytes: string | null; activeSessions: number }> {
    const link = await this.prisma.routerLink.findFirst({
      where: { id, tenantId },
      select: { linkQuotaBytes: true },
    });
    if (!link) throw this.linkNotFound();

    const [agg, activeSessions] = await Promise.all([
      this.prisma.session.aggregate({
        where: { tenantId, voucher: { linkId: id } },
        _sum: { bytesIn: true, bytesOut: true },
      }),
      this.prisma.session.count({
        where: { tenantId, status: SessionStatus.ACTIVE, voucher: { linkId: id } },
      }),
    ]);
    const usedBytes = (agg._sum.bytesIn ?? 0n) + (agg._sum.bytesOut ?? 0n);
    return {
      usedBytes: usedBytes.toString(),
      quotaBytes: link.linkQuotaBytes?.toString() ?? null,
      activeSessions,
    };
  }

  async addMembers(
    tenantId: string,
    actorId: string,
    id: string,
    routerIds: string[],
  ): Promise<RouterLinkView> {
    const link = await this.assertOwnLink(tenantId, id);
    const uniqueRouterIds = [...new Set(routerIds)];
    await this.assertRoutersOwned(uniqueRouterIds);
    if (link.authMode === RouterLinkAuthMode.RADIUS) {
      for (const routerId of uniqueRouterIds) {
        await this.assertRouterAllowedInRadiusLink(routerId);
      }
    }

    await this.prisma.routerLinkMember.createMany({
      data: uniqueRouterIds.map((routerId) => ({ linkId: id, tenantId, routerId })),
      skipDuplicates: true,
    });
    await this.eventLog.success(
      AuditAction.UPDATE,
      'RouterLink',
      id,
      { op: 'addMembers', routerIds: uniqueRouterIds },
      { tenantId, userId: actorId },
    );

    if (
      link.authMode === RouterLinkAuthMode.RADIUS &&
      link.status === RouterLinkStatus.ACTIVE
    ) {
      // Le NAS ajouté n'est pas encore provisionné (radiusReadyAt nul). En scope
      // `member` (défaut), reconcile ne touche QUE les vouchers du nouveau membre
      // (aucun pour l'instant) : les tickets déjà vendus sur les routeurs sains du
      // lien restent distribuables. En scope `link` (kill-switch), l'ancien
      // tout-ou-rien repasse tout le lien non-distribuable jusqu'à ré-activation.
      await this.reconcileDistributable(id);
    }

    return this.getLink(tenantId, id);
  }

  async removeMember(
    tenantId: string,
    actorId: string,
    id: string,
    routerId: string,
  ): Promise<RouterLinkView> {
    const link = await this.assertOwnLink(tenantId, id);
    // Si le lien délègue au RADIUS et est actif, le NAS retiré doit être démantelé :
    // couper use-radius sur le routeur (sinon il reste configuré pour un serveur qui
    // ne le connaît plus) puis le retirer de clients.conf. Sans ça FreeRADIUS garde un
    // NAS fantôme et les vouchers restent faussement distribuables.
    const teardownRadius =
      link.authMode === RouterLinkAuthMode.RADIUS &&
      link.status === RouterLinkStatus.ACTIVE;
    if (teardownRadius) {
      const router = await this.prisma.router.findFirst({
        where: { id: routerId, tenantId, deletedAt: null },
        select: { mode: true },
      });
      if (router?.mode === ManagementMode.REMOTE) {
        await this.disableRadiusOnDevice(routerId, id, 'removeMember');
      }
    }

    await this.prisma.routerLinkMember.deleteMany({
      where: { linkId: id, tenantId, routerId },
    });
    await this.eventLog.success(
      AuditAction.UPDATE,
      'RouterLink',
      id,
      { op: 'removeMember', routerId },
      { tenantId, userId: actorId },
    );

    if (teardownRadius) {
      // clients.conf ne lit plus ce NAS (membre supprimé) ; recalcule la
      // distribuabilité des vouchers sur les membres restants.
      const pushed = await this.syncRadiusClients(id, 'deactivate');
      await this.reconcileDistributable(id, pushed);
    }

    return this.getLink(tenantId, id);
  }

  /** Coupe use-radius sur le routeur. Best-effort : échec loggé, jamais propagé. */
  /**
   * Vrai si `routerId` est encore membre d'un AUTRE lien RADIUS ACTIF que
   * `excludeLinkId`. `use-radius` est posé sur le profil hotspot de l'APPAREIL
   * (global au routeur) : le couper pour un lien tuerait RADIUS sur tous les
   * autres liens qu'il sert encore.
   */
  private async routerServesOtherActiveRadiusLink(
    routerId: string,
    excludeLinkId: string,
  ): Promise<boolean> {
    const other = await this.prisma.routerLinkMember.count({
      where: {
        routerId,
        linkId: { not: excludeLinkId },
        link: {
          authMode: RouterLinkAuthMode.RADIUS,
          status: RouterLinkStatus.ACTIVE,
        },
      },
    });
    return other > 0;
  }

  private async disableRadiusOnDevice(
    routerId: string,
    linkId: string,
    stage: string,
  ): Promise<void> {
    // Ne jamais couper use-radius si le routeur sert encore un autre lien RADIUS
    // actif : sinon ses tickets (et ceux de l'autre lien) seraient refusés.
    if (await this.routerServesOtherActiveRadiusLink(routerId, linkId)) {
      this.logger.log(
        `use-radius conservé sur ${routerId} (membre d'un autre lien RADIUS actif, stage=${stage})`,
      );
      return;
    }
    try {
      await this.remote.run(routerId, async (c) => {
        const profile = await profileNameForServer(c, HS_SERVER);
        await disableHotspotRadius(c, profile);
      });
    } catch (err) {
      this.logger.warn({
        errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
        linkId,
        routerId,
        stage,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * À appeler AVANT la suppression d'un routeur (ses appartenances disparaissent
   * avec lui) : relève, sans rien modifier, ce qu'il faudra démonter une fois la
   * suppression validée — use-radius sur l'appareil, puis clients.conf et la
   * distribuabilité (cf. syncAfterRouterRemoval).
   */
  async planRouterRemoval(routerId: string): Promise<RouterRemovalRadiusPlan> {
    const memberships = await this.prisma.routerLinkMember.findMany({
      where: { routerId, link: { authMode: RouterLinkAuthMode.RADIUS } },
      select: {
        linkId: true,
        link: { select: { status: true } },
        router: { select: { mode: true } },
      },
    });
    const active = memberships.filter((m) => m.link.status === RouterLinkStatus.ACTIVE);
    return {
      needsSync: memberships.length > 0,
      activeLinkIds: active.map((m) => m.linkId),
      disableOnDevice: active.length > 0 && active[0].router.mode === ManagementMode.REMOTE,
    };
  }

  /**
   * À appeler APRÈS la suppression validée en base : retire le NAS de
   * clients.conf (sinon son bloc, IP + secret, survit et s'appliquerait au
   * prochain routeur réutilisant cette wgIp) puis recalcule la distribuabilité
   * des vouchers des membres restants.
   */
  async syncAfterRouterRemoval(plan: RouterRemovalRadiusPlan): Promise<void> {
    if (!plan.needsSync) return;
    const pushed = await this.syncRadiusClients(plan.activeLinkIds[0] ?? 'router-removal', 'deactivate');
    for (const linkId of plan.activeLinkIds) {
      await this.reconcileDistributable(linkId, pushed);
    }
  }

  /** Bascule DIRECT↔RADIUS. →RADIUS re-valide les membres ; →DIRECT rollback. */
  async setAuthMode(
    tenantId: string,
    actorId: string,
    id: string,
    authMode: RouterLinkAuthMode,
  ): Promise<RouterLinkView> {
    const link = await this.assertOwnLink(tenantId, id);
    if (link.authMode === authMode) return this.getLink(tenantId, id);

    if (authMode === RouterLinkAuthMode.RADIUS) {
      const members = await this.prisma.routerLinkMember.findMany({
        where: { linkId: id, tenantId },
        select: { routerId: true },
      });
      for (const member of members) {
        await this.assertRouterAllowedInRadiusLink(member.routerId);
      }
      await this.prisma.routerLink.updateMany({
        where: { id, tenantId },
        data: { authMode },
      });
    } else {
      // RADIUS → DIRECT : retirer la délégation RADIUS avant de rebasculer.
      await this.deactivateLink(id);
      await this.prisma.routerLink.updateMany({
        where: { id, tenantId },
        data: { authMode },
      });
    }

    await this.eventLog.success(
      AuditAction.UPDATE,
      'RouterLink',
      id,
      { op: 'setAuthMode', authMode },
      { tenantId, userId: actorId },
    );
    return this.getLink(tenantId, id);
  }

  /** Activation RADIUS, gatée par l'interrupteur plateforme + isolation tenant. */
  async activate(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ total: number; ready: number }> {
    if (!this.config.get('RADIUS_ENABLED', { infer: true })) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.RADIUS_DISABLED,
        "La fonctionnalité RADIUS est désactivée sur la plateforme (RADIUS_ENABLED=false).",
      );
    }
    await this.subscriptions.assertRouterLinking(tenantId);
    await this.assertOwnLink(tenantId, id);
    const result = await this.activateLink(id);
    await this.eventLog.success(
      AuditAction.PROVISION,
      'RouterLink',
      id,
      { op: 'activate', ...result },
      { tenantId, userId: actorId },
    );
    return result;
  }

  /** Rollback de la délégation RADIUS + isolation tenant. */
  async deactivate(tenantId: string, actorId: string, id: string): Promise<void> {
    await this.assertOwnLink(tenantId, id);
    await this.deactivateLink(id);
    await this.eventLog.success(
      AuditAction.REVOKE,
      'RouterLink',
      id,
      { op: 'deactivate' },
      { tenantId, userId: actorId },
    );
  }

  /**
   * Suppression d'un lien = archivage (soft-delete). Si le lien est encore RADIUS
   * (délégation active), on démantèle d'abord proprement sur les routeurs
   * (use-radius=no + retrait de clients.conf, idempotent) puis on passe le lien en
   * ARCHIVED → il disparaît de la liste. Les vouchers conservent leur linkId pour
   * l'historique/compta ; ils deviennent non distribuables (via deactivateLink).
   */
  async archive(tenantId: string, actorId: string, id: string): Promise<void> {
    const link = await this.assertOwnLink(tenantId, id);
    if (link.authMode === RouterLinkAuthMode.RADIUS) {
      await this.deactivateLink(id);
    }
    await this.prisma.routerLink.update({
      where: { id },
      data: { status: RouterLinkStatus.ARCHIVED },
    });
    await this.eventLog.success(
      AuditAction.DELETE,
      'RouterLink',
      id,
      { op: 'archive' },
      { tenantId, userId: actorId },
    );
  }

  private async assertOwnLink(
    tenantId: string,
    id: string,
  ): Promise<{ id: string; authMode: RouterLinkAuthMode; status: RouterLinkStatus }> {
    const link = await this.prisma.routerLink.findFirst({
      where: { id, tenantId },
      select: { id: true, authMode: true, status: true },
    });
    if (!link) throw this.linkNotFound();
    return link;
  }

  /**
   * Vérifie que chaque routeur appartient bien au tenant courant. Router est
   * tenant-scoped par le middleware Prisma : un id d'un autre tenant (ou absent)
   * ne ressort pas et est rejeté en ROUTER_NOT_FOUND.
   */
  private async assertRoutersOwned(routerIds: string[]): Promise<void> {
    if (routerIds.length === 0) return;
    const found = await this.prisma.router.findMany({
      where: { id: { in: routerIds }, deletedAt: null },
      select: { id: true },
    });
    if (found.length !== routerIds.length) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.ROUTER_NOT_FOUND,
        'Routeur introuvable — il a peut-être été supprimé ou appartient à un autre compte.',
      );
    }
  }

  private async uniqueSlug(tenantId: string, base: string): Promise<string> {
    const existing = await this.prisma.routerLink.findMany({
      where: { tenantId, slug: { startsWith: base } },
      select: { slug: true },
    });
    const taken = new Set(existing.map((l) => l.slug));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) {
      const candidate = `${base}-${i}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  private linkNotFound(): BusinessException {
    return new BusinessException(
      HttpStatus.NOT_FOUND,
      ErrorCode.REMOTE_ACCESS_NOT_FOUND,
      'Lien introuvable.',
    );
  }

  private interimUpdate(): string {
    return `${this.config.get('RADIUS_INTERIM_INTERVAL', { infer: true })}s`;
  }

  /**
   * Garde-fou composition : un routeur LOCAL ne peut jamais rejoindre un lien
   * RADIUS (le VPS n'est pas joignable depuis un LAN privé — V1 REMOTE/WG seul).
   * À appeler avant d'ajouter un membre à un lien RADIUS.
   */
  async assertRouterAllowedInRadiusLink(routerId: string): Promise<void> {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { mode: true },
    });
    if (!router) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.ROUTER_NOT_FOUND,
        'Routeur introuvable — il a peut-être été supprimé.',
      );
    }
    if (router.mode === ManagementMode.LOCAL) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ROUTER_LINK_LOCAL_NOT_ALLOWED_IN_RADIUS,
        'Un routeur en mode LOCAL ne peut pas déléguer au RADIUS : la liaison RADIUS exige des routeurs distants (REMOTE/WireGuard).',
      );
    }
  }

  /**
   * Active la délégation RADIUS d'un lien : pour chaque NAS membre REMOTE, pose
   * le client RADIUS (→ serveur WG) et passe son profil hotspot en use-radius,
   * puis confirme. Échec PER-ROUTEUR (un membre injoignable n'empêche pas les
   * autres). Quand TOUS les membres sont prêts → les vouchers du lien deviennent
   * distribuables ; sinon la distribuabilité retombe à false.
   */
  async activateLink(linkId: string): Promise<{ total: number; ready: number }> {
    const link = await this.prisma.routerLink.findFirst({
      where: { id: linkId },
      select: { id: true, authMode: true },
    });
    if (!link) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.REMOTE_ACCESS_NOT_FOUND, 'Lien introuvable.');
    }
    if (link.authMode !== RouterLinkAuthMode.RADIUS) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ROUTER_LINK_LOCAL_NOT_ALLOWED_IN_RADIUS,
        "Ce lien n'est pas en mode RADIUS.",
      );
    }

    const members = await this.prisma.routerLinkMember.findMany({
      where: { linkId },
      select: {
        id: true,
        routerId: true,
        radiusReadyAt: true,
        router: { select: { mode: true } },
      },
    });

    const server = this.wgServerIp();
    const interimUpdate = this.interimUpdate();

    for (const member of members) {
      // V1 : seuls les routeurs REMOTE sont provisionnables (VPS injoignable en LAN).
      if (member.router.mode !== ManagementMode.REMOTE) {
        this.logger.warn({
          errorCode: ErrorCode.ROUTER_LINK_LOCAL_NOT_ALLOWED_IN_RADIUS,
          linkId,
          routerId: member.routerId,
        });
        continue;
      }
      await this.provisionMember(linkId, member, { server, interimUpdate });
    }

    // Enrôle les NAS (radiusReadyAt) côté FreeRADIUS : écrit clients.conf + reload.
    // Sans ça, FreeRADIUS rejette les Access-Request avant d'appeler l'API.
    const pushed = await this.syncRadiusClients(linkId, 'activate');

    // Fail-closed : si clients.conf n'a pas été poussé, les NAS sont inconnus de
    // FreeRADIUS. On NE rend PAS les vouchers distribuables (tickets vendus mais
    // inutilisables). Un resync ultérieur rétablira la distribuabilité.
    return this.reconcileDistributable(linkId, pushed);
  }

  /**
   * Provisionne UN membre REMOTE : pose le client RADIUS (→ serveur WG), passe
   * son profil hotspot en use-radius, confirme, puis marque `radiusReadyAt`.
   * Échec isolé (log + audit warning, jamais de secret), renvoie false sans
   * lever — l'appelant (activateLink boucle, cron de retry) ne doit pas casser
   * le traitement des autres membres. Le contexte RADIUS est passé par
   * l'appelant (dérivé une seule fois par passe).
   */
  async provisionMember(
    linkId: string,
    member: { id: string; routerId: string; radiusReadyAt: Date | null },
    ctx: { server: string; interimUpdate: string },
  ): Promise<boolean> {
    try {
      const secret = await this.ensureRouterSecret(member.routerId);
      const ready = await this.remote.run(member.routerId, async (c) => {
        await ensureRadiusClient(c, { server: ctx.server, secret });
        // CoA entrant : sans `/radius incoming accept=yes`, le routeur ignore les
        // Disconnect émis par le VPS → déconnexion active inopérante.
        await ensureRadiusIncoming(c);
        const profile = await profileNameForServer(c, HS_SERVER);
        await ensureHotspotUsesRadius(c, profile, { interimUpdate: ctx.interimUpdate });
        return hotspotProfileUsesRadius(c, profile);
      });
      if (!ready) {
        throw new Error('use-radius non confirmé sur le profil hotspot');
      }
      await this.markMemberRadius(member.id, member.radiusReadyAt, true);
      return true;
    } catch (err) {
      // Échec per-routeur : on log et on continue, sans casser les autres.
      this.logger.error({
        errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
        linkId,
        routerId: member.routerId,
        error: err instanceof Error ? err.message : String(err),
      });
      await this.eventLog.warning(AuditAction.UPDATE, 'RouterLinkMember', member.id, {
        routerId: member.routerId,
        linkId,
        errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
      });
      return false;
    }
  }

  /** Contexte RADIUS (serveur WG + intervalle interim) dérivé une fois par passe. */
  radiusProvisionContext(): { server: string; interimUpdate: string } {
    return { server: this.wgServerIp(), interimUpdate: this.interimUpdate() };
  }

  /**
   * Rollback : retire la délégation RADIUS de chaque membre (use-radius=no),
   * remet radiusReadyAt=null, et rend les vouchers non distribuables.
   */
  async deactivateLink(linkId: string): Promise<void> {
    const members = await this.prisma.routerLinkMember.findMany({
      where: { linkId },
      select: {
        id: true,
        routerId: true,
        radiusReadyAt: true,
        router: { select: { mode: true } },
      },
    });
    for (const member of members) {
      if (member.router.mode === ManagementMode.REMOTE) {
        // Passe par le helper gardé : ne coupe use-radius que si le routeur ne
        // sert aucun autre lien RADIUS actif.
        await this.disableRadiusOnDevice(member.routerId, linkId, 'deactivateLink');
      }
      await this.markMemberRadius(member.id, member.radiusReadyAt, false);
    }
    await this.prisma.voucher.updateMany({
      where: { linkId },
      data: { radiusDistributable: false },
    });

    // Retire les NAS de ce lien de clients.conf (radiusReadyAt remis à null ci-dessus).
    await this.syncRadiusClients(linkId, 'deactivate');
  }

  /**
   * Transition gardée de l'état d'onboarding RADIUS d'un membre. Centralise les
   * écritures de `radiusReadyAt` : dérive l'état courant, vérifie que la cible est
   * atteignable (table de transitions), puis persiste. N'est appelé que dans un
   * contexte RADIUS (activateLink/deactivateLink), d'où authMode=RADIUS.
   */
  private async markMemberRadius(
    memberId: string,
    currentReadyAt: Date | null,
    ready: boolean,
  ): Promise<void> {
    const from = routerLinkMemberState(RouterLinkAuthMode.RADIUS, currentReadyAt);
    const to = ready ? RouterLinkMemberState.READY : RouterLinkMemberState.PENDING;
    assertTransition(from, to);
    await this.prisma.routerLinkMember.update({
      where: { id: memberId },
      data: { radiusReadyAt: ready ? new Date() : null },
    });
  }

  /**
   * Pousse clients.conf vers FreeRADIUS. Échec NON bloquant pour les autres étapes
   * (la base reste la source de vérité, un resync peut être rejoué), mais on
   * retourne false pour que l'appelant garde les vouchers non distribuables.
   * On log l'erreur (jamais le secret).
   */
  private async syncRadiusClients(
    linkId: string,
    stage: 'activate' | 'deactivate',
  ): Promise<boolean> {
    try {
      await this.clientsSync.sync();
      return true;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logger.error({
        errorCode: ErrorCode.RADIUS_PROVISION_FAILED,
        linkId,
        stage: `${stage}:clients-sync`,
        error,
      });
      // Push clients.conf non appliqué : FreeRADIUS ne verra pas l'état attendu
      // des NAS. Alerte l'exploitant (dédupliquée par lien+étape).
      void this.alerts.emit(
        `radius.sync-failed:${linkId}:${stage}`,
        'RADIUS sync échoué',
        `Le push clients.conf a échoué (lien ${linkId}, étape ${stage}). Les NAS concernés peuvent être inconnus de FreeRADIUS.`,
        { linkId, stage, error },
      );
      return false;
    }
  }

  /**
   * Distribuabilité par routeur ÉMETTEUR (scope `member`, défaut) : un voucher
   * est distribuable si son propre routeur émetteur est READY (radiusReadyAt non
   * nul) et que le push clients.conf a réussi. Un membre PENDING n'affecte que
   * SES vouchers — un routeur hors ligne ne casse plus la vente des routeurs
   * sains du même lien (cf. CLAUDE.md « per-router, one failure doesn't cascade »).
   *
   * Scope `link` (kill-switch `RADIUS_DISTRIBUTABLE_SCOPE=link`) : ancien
   * comportement tout-ou-rien, conservé comme secours sans redéploiement.
   *
   * `where` toujours borné par `linkId` (anti-IDOR : Voucher est hors tenant-middleware).
   */
  private async reconcileDistributable(
    linkId: string,
    radiusPushed = true,
  ): Promise<{ total: number; ready: number }> {
    const members = await this.prisma.routerLinkMember.findMany({
      where: { linkId },
      select: { routerId: true, radiusReadyAt: true },
    });
    const total = members.length;
    const readyRouterIds = members
      .filter((m) => m.radiusReadyAt !== null)
      .map((m) => m.routerId);
    const ready = readyRouterIds.length;
    const pendingRouterIds = members
      .filter((m) => m.radiusReadyAt === null)
      .map((m) => m.routerId);

    if (this.config.get('RADIUS_DISTRIBUTABLE_SCOPE', { infer: true }) === 'link') {
      const allReady = radiusPushed && total > 0 && total === ready;
      await this.prisma.voucher.updateMany({
        where: { linkId },
        data: { radiusDistributable: allReady },
      });
      return { total, ready };
    }

    // Membres READY : distribuables si le push a réussi. Membres PENDING : jamais.
    if (readyRouterIds.length) {
      await this.prisma.voucher.updateMany({
        where: { linkId, routerId: { in: readyRouterIds } },
        data: { radiusDistributable: radiusPushed },
      });
    }
    if (pendingRouterIds.length) {
      await this.prisma.voucher.updateMany({
        where: { linkId, routerId: { in: pendingRouterIds } },
        data: { radiusDistributable: false },
      });
    }
    return { total, ready };
  }

  /**
   * Garantit qu'un secret RADIUS chiffré existe pour ce routeur. S'il est absent,
   * en génère un fort, le chiffre (CryptoService) et le persiste. La propagation
   * vers FreeRADIUS (clients.conf) est faite par RadiusClientsSyncService, appelé
   * en fin d'activateLink/deactivateLink.
   */
  private async ensureRouterSecret(routerId: string): Promise<string> {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId },
      select: { radiusSecretEncrypted: true },
    });
    if (router?.radiusSecretEncrypted) {
      return this.crypto.decrypt(router.radiusSecretEncrypted);
    }
    const secret = randomBytes(24).toString('base64url');
    // CAS : ne poser le secret que s'il est ENCORE nul. Deux activateLink
    // concurrents (deux liens partageant ce routeur) ne doivent pas générer deux
    // secrets divergents — sinon celui poussé sur le MikroTik peut différer de la
    // base (et de clients.conf), et l'authentification RADIUS casse.
    const written = await this.prisma.router.updateMany({
      where: { id: routerId, radiusSecretEncrypted: null },
      data: { radiusSecretEncrypted: this.crypto.encrypt(secret) },
    });
    if (written.count === 0) {
      // Un concurrent a posé le secret entre le read et le write : on adopte le sien.
      const winner = await this.prisma.router.findFirst({
        where: { id: routerId },
        select: { radiusSecretEncrypted: true },
      });
      if (winner?.radiusSecretEncrypted) {
        return this.crypto.decrypt(winner.radiusSecretEncrypted);
      }
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.ROUTER_NOT_FOUND,
        'Routeur introuvable — il a peut-être été supprimé.',
      );
    }
    this.logger.log({
      event: 'radius.router_secret_generated',
      routerId,
    });
    return secret;
  }
}

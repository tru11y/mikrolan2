import {
  Injectable,
  Logger,
  HttpStatus,
  StreamableFile,
} from '@nestjs/common';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import {
  AuditAction,
  BillingPeriod,
  ManagementMode,
  NotificationType,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  Prisma,
  RemotePeerStatus,
  SubscriptionPlan,
  SubscriptionStatus,
  TenantStatus,
  UserRole,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import type { TenantContext } from '../../common/context/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { EventLogService } from '../events/event-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PERIOD_DAYS, TiersService, periodAmount } from './tiers.service';

/** Essai à l'inscription : accès PRO complet (distant compris). À l'expiration, retour au gratuit (local). */
export const TRIAL_DAYS = 7;

export type EntitlementTier = 'FREE' | 'TRIAL' | 'PRO' | 'LOCKED';

export interface Entitlement {
  tier: EntitlementTier;
  /** Local (LAN) management of routers, tickets, plans, reports. */
  localAllowed: boolean;
  /** Cloud + WireGuard management. PRO only. */
  remoteAllowed: boolean;
  /** End of the trial or of the paid period, whichever applies. */
  endsAt: Date | null;
  /** Whole days remaining, 0 once expired. */
  daysLeft: number;
  /** Formule souscrite, `null` en essai ou après retour au gratuit. */
  tierKey: string | null;
  /** Routeurs autorisés par la formule ; `null` = illimité. */
  routerLimit: number | null;
  /** Utilisateurs autorisés par la formule ; `null` = illimité. */
  userLimit: number | null;
  /** Sauvegarde cloud des lots de tickets (coffre PDF). */
  cloudBackup: boolean;
  /** Impression PDF A4/A3 (appliquée côté app : le PDF est généré sur l'appareil). */
  a4Printing: boolean;
  prioritySupport: boolean;
  /** Option payante : mutualiser 2+ routeurs sur un seul hotspot (quota partagé). */
  routerLinking: boolean;
  /** Option payante : vendre des tickets en ligne sur le compte marchand du tenant. */
  onlineTicketSales: boolean;
}

function daysUntil(end: Date | null): number {
  if (!end) return 0;
  return Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86_400_000));
}

/**
 * Pays ouverts à la vente de tickets en ligne, tels que l'app les enregistre
 * sur le compte. Phase pilote : Côte d'Ivoire seule, le temps de l'éprouver.
 */
const ONLINE_TICKET_SALES_COUNTRIES: readonly string[] = ["Côte d'Ivoire"];

@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tiers: TiersService,
    private readonly events: EventsService,
    private readonly notifications: NotificationsService,
    private readonly eventLog: EventLogService,
  ) {}

  getForTenant(tenantId: string) {
    return this.prisma.subscription.findUnique({
      where: { tenantId },
      select: {
        plan: true,
        status: true,
        billingPeriod: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        updatedAt: true,
        tier: { select: { key: true, name: true, monthlyXof: true } },
      },
    });
  }

  /**
   * What a tenant is allowed to do right now.
   *
   * FREE = permanent local version (LAN management, tickets, plans).
   * TRIAL = essai en cours : mêmes droits que PRO, sans formule ni limite.
   * PRO  = paid plan with remote access (WireGuard, diagnostics, support).
   * LOCKED = PRO expired, must renew — local still works via FREE fallback.
   *
   * A FREE tenant is NEVER locked out. Only an expired PRO reverts to FREE.
   */
  async getEntitlement(tenantId: string): Promise<Entitlement> {
    const sub = await this.prisma.subscription.findUnique({
      where: { tenantId },
      select: {
        plan: true,
        status: true,
        currentPeriodEnd: true,
        routerLimitOverride: true,
        userLimitOverride: true,
        tier: { select: { key: true, routerLimit: true, userLimit: true, remoteAccess: true, cloudBackup: true, a4Printing: true, prioritySupport: true, routerLinking: true, onlineTicketSales: true } },
        tenant: { select: { country: true } },
      },
    });

    const expired =
      !sub?.currentPeriodEnd || sub.currentPeriodEnd.getTime() < Date.now();

    // Active PRO subscription → full access (local + remote).
    if (
      sub?.plan === SubscriptionPlan.PRO &&
      sub.status === SubscriptionStatus.ACTIVE &&
      !expired
    ) {
      if (!sub.tier) {
        this.logger.warn(`PRO subscription without tierId for tenant ${tenantId}`);
      }
      return {
        tier: 'PRO',
        localAllowed: true,
        remoteAllowed: sub.tier?.remoteAccess ?? true,
        endsAt: sub.currentPeriodEnd,
        daysLeft: daysUntil(sub.currentPeriodEnd),
        tierKey: sub.tier?.key ?? null,
        routerLimit: sub.routerLimitOverride ?? sub.tier?.routerLimit ?? null,
        userLimit: sub.userLimitOverride ?? sub.tier?.userLimit ?? null,
        // PRO sans formule (état hérité) : accès distant conservé, mais aucune option payante.
        cloudBackup: sub.tier?.cloudBackup ?? false,
        a4Printing: sub.tier?.a4Printing ?? false,
        prioritySupport: sub.tier?.prioritySupport ?? false,
        routerLinking: sub.tier?.routerLinking ?? false,
        onlineTicketSales:
          (sub.tier?.onlineTicketSales ?? false) &&
          ONLINE_TICKET_SALES_COUNTRIES.includes(sub.tenant?.country ?? ''),
      };
    }

    if (sub?.status === SubscriptionStatus.TRIALING && !expired) {
      return {
        tier: 'TRIAL',
        localAllowed: true,
        remoteAllowed: true,
        endsAt: sub.currentPeriodEnd,
        daysLeft: daysUntil(sub.currentPeriodEnd),
        tierKey: null,
        routerLimit: sub.routerLimitOverride ?? null,
        userLimit: sub.userLimitOverride ?? null,
        cloudBackup: true,
        a4Printing: true,
        prioritySupport: false,
        // Option payante : non incluse en essai, souscrite via la formule Entreprise.
        routerLinking: false,
        onlineTicketSales: false,
      };
    }

    // FREE plan (or expired PRO / trial fallback) → permanent local access, no remote.
    return {
      tier: 'FREE',
      localAllowed: true,
      remoteAllowed: false,
      endsAt: sub?.currentPeriodEnd ?? null,
      daysLeft: daysUntil(sub?.currentPeriodEnd ?? null),
      tierKey: sub?.tier?.key ?? null,
      routerLimit: sub?.routerLimitOverride ?? sub?.tier?.routerLimit ?? null,
      userLimit: sub?.userLimitOverride ?? sub?.tier?.userLimit ?? null,
      cloudBackup: false,
      a4Printing: false,
      prioritySupport: false,
      routerLinking: false,
      onlineTicketSales: false,
    };
  }

  /** True when the tenant may use remote (cloud + WireGuard) management. */
  async isRemoteAllowed(tenantId: string): Promise<boolean> {
    return (await this.getEntitlement(tenantId)).remoteAllowed;
  }

  /**
   * Garde l'option payante « liaison de routeurs ». À appeler avant de créer ou
   * d'activer un RouterLink : seul un tenant dont la formule inclut
   * `routerLinking` (Entreprise) y a droit.
   */
  async assertRouterLinking(tenantId: string): Promise<void> {
    if (!(await this.getEntitlement(tenantId)).routerLinking) {
      throw new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.ROUTER_LINKING_NOT_ENTITLED,
        'La liaison de routeurs est une option de la formule Entreprise. Mettez à niveau votre abonnement pour mutualiser plusieurs routeurs sur un même hotspot.',
      );
    }
  }

  /**
   * Garde l'option payante « vente de tickets en ligne ». À appeler avant de
   * configurer un compte marchand ou d'ouvrir un portail de paiement.
   */
  async assertOnlineTicketSales(tenantId: string): Promise<void> {
    if (!(await this.getEntitlement(tenantId)).onlineTicketSales) {
      throw new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.ONLINE_TICKET_SALES_NOT_ENTITLED,
        "La vente de tickets en ligne n'est pas incluse dans votre formule. Mettez à niveau votre abonnement pour encaisser vos clients par Mobile Money.",
      );
    }
  }

  async assertUserLimit(tenantId: string): Promise<void> {
    const entitlement = await this.getEntitlement(tenantId);
    if (entitlement.userLimit === null) return;
    const count = await this.prisma.user.count({
      where: { tenantId, status: 'ACTIVE' },
    });
    if (count >= entitlement.userLimit) {
      throw new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.USER_LIMIT_REACHED,
        `Votre formule autorise ${entitlement.userLimit} utilisateur${entitlement.userLimit > 1 ? 's' : ''}. Passez à une formule supérieure pour en ajouter.`,
        { limit: entitlement.userLimit, used: count },
      );
    }
  }

  /**
   * Tenant OWNER requests PRO. Creates (or returns) a PENDING manual invoice.
   *
   * Le montant est figé ici, à partir de la grille du moment : une révision
   * ultérieure des tarifs ne doit pas changer ce que le client a demandé à
   * payer.
   */
  requestUpgrade(
    tenantId: string,
    userId: string,
    note?: string,
    tierKey?: string,
    billingPeriod: BillingPeriod = BillingPeriod.MONTHLY,
  ) {
    return this.eventLog.guard({ action: AuditAction.SUBSCRIBE, entityType: 'Invoice', metadata: { kind: 'upgrade-request', tier: tierKey ?? null, billingPeriod }, actor: { tenantId, userId } }, () => this.requestUpgradeInner(tenantId, userId, note, tierKey, billingPeriod));
  }

  /**
   * Monter est libre ; descendre passe par le support (utilisateurs, accès
   * distants et sauvegardes déjà créés à traiter à la main).
   */
  async assertNotDowngrade(tenantId: string, tier: { monthlyXof: number }): Promise<void> {
    const current = await this.getEntitlement(tenantId);
    if (current.tier !== 'PRO' || !current.tierKey) return;
    const held = await this.prisma.subscriptionTier.findUnique({
      where: { key: current.tierKey },
      select: { monthlyXof: true },
    });
    if (held && tier.monthlyXof < held.monthlyXof) {
      throw new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.TIER_DOWNGRADE_NOT_ALLOWED,
        'Pour passer à une formule inférieure, contactez le support.',
      );
    }
  }

  private async requestUpgradeInner(
    tenantId: string,
    userId: string,
    note?: string,
    tierKey?: string,
    billingPeriod: BillingPeriod = BillingPeriod.MONTHLY,
  ) {
    const tier = tierKey
      ? await this.tiers.getByKeyOrThrow(tierKey)
      : await this.tiers.defaultUpgradeTier();

    await this.assertNotDowngrade(tenantId, tier);

    // Une demande en attente existe déjà : on la met à jour plutôt que d'en
    // empiler une seconde, sinon la file d'attente de l'administrateur se
    // remplit de doublons au moindre double-appui.
    // `tierId: { not: null }` isole les factures d'abonnement : une facture
    // comptable (AccountingService.generateInvoice, tierId null) ne doit jamais
    // être réécrite par une demande d'upgrade (CA faussé).
    const existing = await this.prisma.invoice.findFirst({
      where: { tenantId, status: PaymentStatus.PENDING, tierId: { not: null } },
      orderBy: { createdAt: 'desc' },
    });

    const amount = periodAmount(tier, billingPeriod);
    const periodDays = PERIOD_DAYS[billingPeriod];

    const invoice = existing
      ? await this.prisma.invoice.update({
          where: { id: existing.id },
          data: {
            amount,
            tierId: tier.id,
            billingPeriod,
            periodDays,
            note: note ?? existing.note,
          },
        })
      : await this.prisma.invoice.create({
          data: {
            tenantId,
            amount,
            currency: 'XOF',
            tierId: tier.id,
            billingPeriod,
            periodDays,
            note: note ?? null,
            idempotencyKey: `upgrade-${tenantId}-${randomUUID()}`,
            status: PaymentStatus.PENDING,
          },
        });

    await this.audit(tenantId, userId, AuditAction.SUBSCRIBE, 'Invoice', invoice.id, {
      kind: 'upgrade-request',
      tier: tier.key,
      billingPeriod,
      note: note ?? null,
    });

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true },
    });

    // La plateforme apprend la demande immédiatement : c'est sa file de travail.
    this.events.publishPlatform({
      type: NotificationType.UPGRADE_REQUESTED,
      title: 'Demande d\'activation',
      body: `${tenant?.name ?? 'Un compte'} demande la formule ${tier.name}.`,
      data: {
        tenantId,
        invoiceId: invoice.id,
        amount,
        tierKey: tier.key,
        note: note ?? null,
      },
    });

    return {
      invoice: {
        id: invoice.id,
        amount: invoice.amount,
        currency: invoice.currency,
        status: invoice.status,
        tierKey: tier.key,
        tierName: tier.name,
        billingPeriod: invoice.billingPeriod,
      },
      instructions:
        'Votre demande est enregistrée. Un administrateur activera votre ' +
        'abonnement après validation manuelle du paiement.',
    };
  }

  /**
   * Platform admin activates PRO for a tenant after validating payment.
   *
   * `periodDays` et la formule proviennent de la facture réglée quand elle
   * existe : ressaisir la durée à la main était une source d'écart entre ce
   * que le client a payé et ce qu'il obtient.
   */
  /**
   * Activation directe par SUPER_ADMIN. Ne doit jamais court-circuiter un
   * paiement SasPay : tant qu'une facture SASPAY est en attente (ou ciblée),
   * seule la confirmation du webhook peut activer. Le webhook appelle
   * `activate()` directement, sans passer par cette garde.
   */
  async activateManually(
    tenantId: string,
    actorId: string,
    periodDays?: number,
    invoiceId?: string,
  ) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.TENANT_NOT_FOUND, 'Compte introuvable');

    // Facture ciblée résolue DANS ce tenant : inconnue ou d'un autre tenant → même 404.
    const target = invoiceId
      ? await this.prisma.invoice.findFirst({ where: { id: invoiceId, tenantId }, select: { provider: true } })
      : null;
    if (invoiceId && !target) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.INVOICE_NOT_FOUND, 'Facture introuvable');
    }

    const saspayPending = await this.prisma.invoice.findFirst({
      where: { tenantId, provider: PaymentProvider.SASPAY, status: PaymentStatus.PENDING },
      select: { id: true },
    });
    if (target?.provider === PaymentProvider.SASPAY || saspayPending) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.SASPAY_PAYMENT_CONFIRMATION_REQUIRED,
        "Un paiement SasPay est en attente : l'activation se fait uniquement à la confirmation du paiement.",
      );
    }
    return this.activate(tenantId, actorId, periodDays, invoiceId);
  }

  async activate(
    tenantId: string,
    actorId: string,
    periodDays?: number,
    invoiceId?: string,
  ) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    if (!sub) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.SUBSCRIPTION_NOT_FOUND, 'Abonnement introuvable.');

    const invoice = await this.prisma.invoice.findFirst({
      where: invoiceId
        ? { id: invoiceId, tenantId }
        : { tenantId, status: PaymentStatus.PENDING, tierId: { not: null } },
      orderBy: { createdAt: 'desc' },
      include: { tier: true },
    });

    // Un PRO sans formule n'a ni limites ni options définies : on refuse de
    // créer cet état plutôt que de deviner ce que le client a payé.
    if (!(invoice?.tierId ?? sub.tierId)) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.PRO_TIER_REQUIRED, 'Activation impossible : aucune formule associée à cette facture ou à l\'abonnement.');
    }

    const days = periodDays ?? invoice?.periodDays ?? PERIOD_DAYS.MONTHLY;
    const now = new Date();
    // Renouvellement avant échéance : on prolonge au lieu d'écraser, sinon le
    // client perd les jours qu'il a déjà payés.
    const from =
      sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() > now.getTime()
        ? sub.currentPeriodEnd
        : now;
    const end = new Date(from.getTime() + days * 86_400_000);

    const notification = await this.prisma.$transaction(async (tx) => {
      if (invoice) {
        const claimed = await tx.invoice.updateMany({
          where: { id: invoice.id, status: PaymentStatus.PENDING },
          data: { status: PaymentStatus.PAID, paidAt: now },
        });
        if (claimed.count === 0) {
          throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.INVOICE_ALREADY_PROCESSED, 'Cette facture a déjà été traitée.');
        }
      } else {
        await tx.invoice.updateMany({
          where: { tenantId, status: PaymentStatus.PENDING, tierId: { not: null } },
          data: { status: PaymentStatus.PAID, paidAt: now },
        });
      }
      await tx.subscription.update({
        where: { tenantId },
        data: {
          plan: SubscriptionPlan.PRO,
          status: SubscriptionStatus.ACTIVE,
          tierId: invoice?.tierId ?? sub.tierId,
          billingPeriod: invoice?.billingPeriod ?? sub.billingPeriod,
          currentPeriodStart: now,
          currentPeriodEnd: end,
        },
      });
      // Un compte supprimé ne doit jamais être réactivé par un paiement tardif :
      // l'exception annule toute la transaction (facture restée PENDING).
      const reactivated = await tx.tenant.updateMany({
        where: { id: tenantId, status: { not: TenantStatus.DELETED } },
        data: { status: TenantStatus.ACTIVE },
      });
      if (reactivated.count === 0) {
        throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.TENANT_DELETED, 'Ce compte a été supprimé : activation impossible.');
      }
      return tx.notification.create({
        data: {
          tenantId,
          type: NotificationType.SUBSCRIPTION_ACTIVATED,
          title: 'Abonnement activé',
          body: invoice?.tier
            ? `Votre formule ${invoice.tier.name} est active jusqu'au ${end.toLocaleDateString('fr-FR')}.`
            : `Votre abonnement PRO est actif jusqu'au ${end.toLocaleDateString('fr-FR')}.`,
        },
      });
    });

    await this.audit(tenantId, actorId, AuditAction.SUBSCRIBE, 'Subscription', tenantId, {
      kind: 'activate-pro',
      periodDays: days,
      invoiceId: invoice?.id ?? null,
      tier: invoice?.tier?.key ?? null,
    });

    this.events.publish(tenantId, {
      type: NotificationType.SUBSCRIPTION_ACTIVATED,
      title: 'Abonnement activé',
      body: 'Votre paiement a été validé. La gestion à distance est débloquée.',
      data: { notificationId: notification.id, endsAt: end.toISOString(), tierKey: invoice?.tier?.key ?? null },
    });
    this.notifications.sendPushToTenant(
      tenantId,
      'Abonnement activé',
      'Votre paiement a été validé. La gestion à distance est débloquée.',
      null,
      { notificationId: notification.id, type: NotificationType.SUBSCRIPTION_ACTIVATED },
    );

    return this.getForTenant(tenantId);
  }

  /** Downgrade to FREE and revoke any remote access (paywall re-enforced). */
  deactivate(tenantId: string, actorId: string) {
    return this.eventLog.guard({ action: AuditAction.SUBSCRIBE, entityType: 'Subscription', entityId: tenantId, metadata: { kind: 'deactivate-pro' }, actor: { tenantId, userId: actorId } }, () => this.deactivateInner(tenantId, actorId));
  }

  private async deactivateInner(tenantId: string, actorId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    if (!sub) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.SUBSCRIPTION_NOT_FOUND, 'Abonnement introuvable.');

    await this.prisma.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { tenantId },
        data: {
          plan: SubscriptionPlan.FREE,
          status: SubscriptionStatus.ACTIVE,
          tierId: null,
          currentPeriodEnd: new Date(),
        },
      });
      await tx.remotePeer.updateMany({
        where: { tenantId, status: RemotePeerStatus.ACTIVE },
        data: { status: RemotePeerStatus.REVOKED, revokedAt: new Date() },
      });
      await tx.router.updateMany({
        where: { tenantId, mode: ManagementMode.REMOTE },
        data: { mode: ManagementMode.LOCAL },
      });
    });

    await this.audit(tenantId, actorId, AuditAction.SUBSCRIBE, 'Subscription', tenantId, {
      kind: 'deactivate-pro',
    });

    return this.getForTenant(tenantId);
  }

  async getInvoiceHistory(tenantId: string) {
    return this.prisma.invoice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        amount: true,
        currency: true,
        billingPeriod: true,
        status: true,
        paidAt: true,
        expiresAt: true,
        createdAt: true,
        tier: { select: { name: true, key: true } },
      },
    });
  }

  async getPaymentInfo() {
    const rows = await this.prisma.platformConfig.findMany({
      where: { key: { in: ['wave_number', 'om_number', 'payment_instructions'] } },
    });
    const map: Record<string, string> = {};
    for (const r of rows) map[r.key] = r.value;
    return {
      wave: map['wave_number'] ?? null,
      orangeMoney: map['om_number'] ?? null,
      instructions: map['payment_instructions'] ?? null,
    };
  }

  uploadProof(
    tenantId: string,
    invoiceId: string,
    method: PaymentMethod,
    file: { buffer: Buffer; originalname: string; mimetype: string },
    note?: string,
  ) {
    return this.eventLog.track({ action: AuditAction.UPLOAD, entityType: 'PaymentProof', metadata: { invoiceId, method }, actor: { tenantId } }, () => this.uploadProofInner(tenantId, invoiceId, method, file, note), (result) => ({ entityId: result.proof.id }));
  }

  private async uploadProofInner(
    tenantId: string,
    invoiceId: string,
    method: PaymentMethod,
    file: { buffer: Buffer; originalname: string; mimetype: string },
    note?: string,
  ) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, tenantId },
    });
    if (!invoice) throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.INVOICE_NOT_FOUND, 'Facture introuvable.');

    // FIND-005: the stored extension is derived exclusively from the
    // server-validated mimetype — never from the client-supplied filename,
    // which cannot be trusted (originalname/mimetype are independently
    // controlled by the caller and were previously never cross-checked).
    const ext = extensionForMimetype(file.mimetype);
    if (!ext) throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.FILE_TYPE_UNSUPPORTED, 'Type de fichier non supporté.');
    if (!hasValidImageSignature(file.buffer, file.mimetype)) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.FILE_INVALID, 'Fichier image invalide.');
    }

    const dir = join(process.cwd(), PROOFS_PRIVATE_DIR);
    await mkdir(dir, { recursive: true });
    // Server-generated name — the client's original filename is never used
    // to build a filesystem path (FIND-005 / path traversal hardening).
    const filename = `${randomUUID()}.${ext}`;
    await writeFile(join(dir, filename), file.buffer);

    const proof = await this.prisma.paymentProof.create({
      data: {
        invoiceId,
        method,
        // New uploads are tagged with the private-storage prefix so the
        // resolver (resolveProofFile) can tell them apart from legacy
        // records that still point at the old, formerly-public directory.
        imageUrl: `${PROOFS_PRIVATE_URL_PREFIX}/${filename}`,
        note: note ?? null,
      },
    });

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true },
    });

    this.events.publishPlatform({
      type: NotificationType.PAYMENT_PROOF_RECEIVED,
      title: 'Preuve de paiement reçue',
      body: `${tenant?.name ?? 'Un client'} a envoyé une preuve de paiement (${method}).`,
      data: { tenantId, invoiceId, proofId: proof.id },
    });

    return { proof, message: 'Preuve envoyée. L\'administrateur validera votre paiement.' };
  }

  /**
   * FIND-004 fix: the only way to retrieve a payment proof's file content.
   * `PaymentProof` has no tenantId column (only a relation through
   * `Invoice`), so it is not — and cannot be — auto-scoped by the Prisma
   * tenant middleware (same structural constraint as `TicketMessage` for
   * FIND-003). Authorization is therefore explicit here: SUPER_ADMIN may
   * read any proof (validation workflow); any other role may only read a
   * proof belonging to an invoice of their own tenant. A non-owning tenant
   * gets the same 404 as a nonexistent proof, never a distinguishing 403 —
   * this avoids confirming to an attacker that a given proofId exists.
   */
  getProofFile(actor: TenantContext, proofId: string) {
    return this.eventLog.track({ action: AuditAction.DOWNLOAD, entityType: 'PaymentProof', entityId: proofId, actor: { tenantId: actor.tenantId, userId: actor.userId } }, () => this.getProofFileInner(actor, proofId));
  }

  private async getProofFileInner(actor: TenantContext, proofId: string): Promise<StreamableFile> {
    const proof = await this.prisma.paymentProof.findUnique({
      where: { id: proofId },
      include: { invoice: { select: { tenantId: true } } },
    });
    if (!proof) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PROOF_NOT_FOUND, 'Preuve introuvable.');

    const isOwner = proof.invoice.tenantId === actor.tenantId;
    if (actor.role !== UserRole.SUPER_ADMIN && !isOwner) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PROOF_NOT_FOUND, 'Preuve introuvable.');
    }

    const { path, ext } = resolveProofFile(proof.imageUrl);
    let buffer: Buffer;
    try {
      buffer = await readFile(path);
    } catch {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PROOF_FILE_NOT_FOUND, 'Fichier de preuve introuvable.');
    }

    const stream = new StreamableFile(buffer, {
      type: MIME_FOR_EXTENSION[ext],
      disposition: `inline; filename="proof.${ext}"`,
    });
    return stream;
  }

  private audit(
    tenantId: string,
    userId: string,
    action: AuditAction,
    entityType: string,
    entityId: string,
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    return this.eventLog.success(action, entityType, entityId, metadata, { tenantId, userId });
  }
}

// ─── Payment proof storage/validation (FIND-004 / FIND-005) ────────────────
//
// These are free functions (not class members) so they can be unit-tested
// directly without instantiating SubscriptionsService or mocking Prisma.

/** New uploads are written here — never registered as a static/public route. */
const PROOFS_PRIVATE_DIR = join('private-uploads', 'proofs');
/** Prefix stored in `imageUrl` for new uploads, to distinguish them from the
 *  legacy `/uploads/proofs/...` records at resolution time. */
const PROOFS_PRIVATE_URL_PREFIX = '/private-uploads/proofs';
/** Where the formerly-public directory used to live — old records still
 *  physically live here and are NOT moved by this fix. */
const PROOFS_LEGACY_DIR = join('uploads', 'proofs');
const PROOFS_LEGACY_URL_PREFIX = '/uploads/proofs';

/** Server-side whitelist: the only extensions this system will ever write
 *  or serve for a payment proof. Never derived from client input. */
const MIME_FOR_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
};
const EXTENSION_FOR_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

/** Returns the server-controlled extension for an accepted mimetype, or
 *  `undefined` if the mimetype is not in the whitelist. Never touches
 *  `originalname` — that value is not trusted anywhere in this module. */
export function extensionForMimetype(mimetype: string): string | undefined {
  return EXTENSION_FOR_MIME[mimetype];
}

/**
 * Minimal, deterministic magic-byte check — deliberately not a general
 * parser. Confirms the buffer actually starts with the signature expected
 * for the *claimed* mimetype, so a client cannot pair `Content-Type:
 * image/png` with an HTML/script payload and have it accepted (FIND-005
 * Scenario D — MIME spoofing).
 */
export function hasValidImageSignature(buffer: Buffer, mimetype: string): boolean {
  if (buffer.length < 8) return false;
  if (mimetype === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimetype === 'image/png') {
    const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return PNG_SIGNATURE.every((byte, i) => buffer[i] === byte);
  }
  return false;
}

const FILENAME_PATTERN = /^[A-Za-z0-9._-]+\.(jpg|jpeg|png)$/i;

/**
 * Resolves a `PaymentProof.imageUrl` DB value to an absolute, contained
 * filesystem path — for both new (`/private-uploads/proofs/...`) and
 * legacy (`/uploads/proofs/...`) records.
 *
 * Security properties, in order:
 *  1. `basename()` discards every directory component of the stored value
 *     — a `..`, an absolute path, or an unexpected separator can only ever
 *     survive as (invalid) characters in the final segment, never as an
 *     actual path traversal, regardless of what the DB value contains.
 *  2. The resulting basename is checked against a strict whitelist regex
 *     (alphanumeric/`.`/`_`/`-` only, one of the three accepted image
 *     extensions) — rejects anything else outright.
 *  3. The final joined path is re-verified to be contained within the
 *     selected root directory (defense in depth; steps 1-2 already make
 *     escaping the root structurally impossible, but this makes the
 *     invariant explicit and independently testable).
 *
 * Throws NotFoundException — not a lower-level error — so a malformed or
 * tampered `imageUrl` never leaks filesystem information to the caller.
 */
export function resolveProofFile(imageUrl: string): { path: string; ext: string } {
  const isLegacy =
    imageUrl.startsWith(PROOFS_LEGACY_URL_PREFIX + '/') ||
    imageUrl.startsWith(PROOFS_LEGACY_URL_PREFIX.slice(1) + '/');
  const root = resolve(process.cwd(), isLegacy ? PROOFS_LEGACY_DIR : PROOFS_PRIVATE_DIR);

  const safeName = basename(imageUrl);
  if (!FILENAME_PATTERN.test(safeName)) {
    throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PROOF_NOT_FOUND, 'Preuve introuvable.');
  }

  const fullPath = resolve(root, safeName);
  if (fullPath !== join(root, safeName) || !fullPath.startsWith(root + sep)) {
    throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PROOF_NOT_FOUND, 'Preuve introuvable.');
  }

  const ext = safeName.split('.').pop()!.toLowerCase();
  const normalizedExt = ext === 'jpeg' ? 'jpg' : ext;
  return { path: fullPath, ext: normalizedExt };
}

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RoutersService } from '../routers/routers.service';

/**
 * Suppression DÉFINITIVE d'un tenant (hard delete), par opposition au
 * soft delete (`status = DELETED`) réversible côté back-office.
 *
 * Partagé par :
 *  - le back-office SUPER_ADMIN (purge d'un compte),
 *  - la suppression de compte par le client lui-même quand il était le dernier
 *    utilisateur (auth.service) : le compte doit disparaître entièrement pour
 *    qu'un retour reparte de zéro (nouveau slug, e-mails libérés).
 *
 * Les relations du schéma n'ont volontairement pas d'`onDelete: Cascade`
 * (règle projet) : l'ordre de suppression est donc explicite, enfants avant
 * parents. N'écrit aucun AuditLog lié au tenant purgé (sa ligne disparaît) :
 * l'appelant trace l'opération sur un tenant survivant.
 */
@Injectable()
export class TenantPurgeService {
  private readonly logger = new Logger(TenantPurgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly routers: RoutersService,
  ) {}

  async purgeTenant(tenantId: string): Promise<void> {
    // Hors transaction : couper WireGuard est best-effort (réseau), un échec ne
    // doit pas empêcher la purge en base.
    await this.routers.teardownTenantRemoteAccess(tenantId);

    await this.prisma.$transaction(
      async (tx) => {
        // Tickets support (messages avant tickets).
        await tx.ticketMessage.deleteMany({ where: { ticket: { tenantId } } });
        await tx.supportTicket.deleteMany({ where: { tenantId } });
        await tx.ticketVault.deleteMany({ where: { tenantId } });
        await tx.ticketVerifierAssignment.deleteMany({ where: { tenantId } });

        // Exploitation des routeurs (sessions, vouchers, plans, liens).
        await tx.session.deleteMany({ where: { tenantId } });
        await tx.voucher.deleteMany({ where: { tenantId } });
        await tx.voucherBatch.deleteMany({ where: { tenantId } });
        await tx.plan.deleteMany({ where: { tenantId } });
        await tx.routerLinkMember.deleteMany({ where: { tenantId } });
        await tx.routerLink.deleteMany({ where: { tenantId } });
        await tx.routerTelemetry.deleteMany({ where: { router: { tenantId } } });
        await tx.notification.deleteMany({ where: { tenantId } });

        // Accès distant : les épisodes d'alerte cascadent leurs tentatives.
        await tx.wgAlertEpisode.deleteMany({ where: { tenantId } });
        await tx.remotePeer.deleteMany({ where: { tenantId } });
        await tx.router.deleteMany({ where: { tenantId } });

        // Facturation.
        await tx.paymentProof.deleteMany({ where: { invoice: { tenantId } } });
        await tx.paymentIntent.deleteMany({ where: { tenantId } });
        await tx.invoice.deleteMany({ where: { tenantId } });
        await tx.subscription.deleteMany({ where: { tenantId } });

        // Comptes et traces.
        await tx.releaseDownload.deleteMany({ where: { tenantId } });
        await tx.refreshToken.deleteMany({ where: { user: { tenantId } } });
        await tx.auditLog.deleteMany({ where: { tenantId } });
        await tx.user.deleteMany({ where: { tenantId } });

        await tx.tenant.delete({ where: { id: tenantId } });
      },
      // Un compte volumineux enchaîne beaucoup de deleteMany : au-delà du
      // timeout interactif par défaut (5 s) la transaction annule tout.
      { timeout: 30_000 },
    );

    this.logger.log(`Tenant ${tenantId} hard-purged`);
  }
}

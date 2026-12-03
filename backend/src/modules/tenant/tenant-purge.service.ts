import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RoutersService } from '../routers/routers.service';
import { RgpdExportService } from './rgpd-export.service';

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
 *
 * Retourne le résumé de l'opération : un export RGPD durable (hors base) écrit
 * avant toute suppression, et le compte de lignes supprimées par table.
 */
@Injectable()
export class TenantPurgeService {
  private readonly logger = new Logger(TenantPurgeService.name);

  // Les grosses tables sont vidées par lots hors transaction pour ne pas
  // dépasser le timeout interactif (chunk = lignes supprimées par itération).
  private static readonly PRE_DELETE_CHUNK = 5000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly routers: RoutersService,
    private readonly rgpdExport: RgpdExportService,
  ) {}

  async purgeTenant(
    tenantId: string,
  ): Promise<{ counts: Record<string, number>; exportPath: string }> {
    const counts: Record<string, number> = {};
    const add = (table: string, n: number): void => {
      if (n > 0) counts[table] = (counts[table] ?? 0) + n;
    };

    // Instantané RGPD AVANT toute suppression : une fois les lignes effacées,
    // ce fichier est la seule trace restante du compte.
    const exportPath = await this.rgpdExport.exportTenant(tenantId);

    // Hors transaction : couper WireGuard est best-effort (réseau), un échec ne
    // doit pas empêcher la purge en base.
    await this.routers.teardownTenantRemoteAccess(tenantId);

    // Pré-purge hors transaction des tables à fort volume (sessions, vouchers),
    // par lots, pour que la transaction finale reste petite et rapide. Ordre FK
    // respecté : Session (enfant de Voucher) avant Voucher.
    add(
      'session',
      await this.drainChunks(
        (take) =>
          this.prisma.session.findMany({ where: { tenantId }, select: { id: true }, take }),
        (ids) => this.prisma.session.deleteMany({ where: { id: { in: ids } } }),
      ),
    );
    add(
      'voucher',
      await this.drainChunks(
        (take) =>
          this.prisma.voucher.findMany({ where: { tenantId }, select: { id: true }, take }),
        (ids) => this.prisma.voucher.deleteMany({ where: { id: { in: ids } } }),
      ),
    );

    await this.prisma.$transaction(
      async (tx) => {
        // Tickets support (messages avant tickets).
        add('ticketMessage', (await tx.ticketMessage.deleteMany({ where: { ticket: { tenantId } } })).count);
        add('supportTicket', (await tx.supportTicket.deleteMany({ where: { tenantId } })).count);
        add('ticketVault', (await tx.ticketVault.deleteMany({ where: { tenantId } })).count);
        add('ticketVerifierAssignment', (await tx.ticketVerifierAssignment.deleteMany({ where: { tenantId } })).count);

        // Exploitation des routeurs (sessions/vouchers déjà vidés en pré-purge).
        add('voucherBatch', (await tx.voucherBatch.deleteMany({ where: { tenantId } })).count);
        add('plan', (await tx.plan.deleteMany({ where: { tenantId } })).count);
        add('routerLinkMember', (await tx.routerLinkMember.deleteMany({ where: { tenantId } })).count);
        add('routerLink', (await tx.routerLink.deleteMany({ where: { tenantId } })).count);
        add('routerTelemetry', (await tx.routerTelemetry.deleteMany({ where: { router: { tenantId } } })).count);
        add('notification', (await tx.notification.deleteMany({ where: { tenantId } })).count);

        // Accès distant : les épisodes d'alerte cascadent leurs tentatives.
        add('wgAlertEpisode', (await tx.wgAlertEpisode.deleteMany({ where: { tenantId } })).count);
        // Les sessions de tunnel référencent le peer (FK RESTRICT) : les purger
        // avant, sinon le delete de remotePeer viole la contrainte et avorte tout.
        add('remoteTunnelSession', (await tx.remoteTunnelSession.deleteMany({ where: { peer: { tenantId } } })).count);
        add('remotePeer', (await tx.remotePeer.deleteMany({ where: { tenantId } })).count);
        add('router', (await tx.router.deleteMany({ where: { tenantId } })).count);

        // Facturation.
        add('paymentProof', (await tx.paymentProof.deleteMany({ where: { invoice: { tenantId } } })).count);
        add('paymentIntent', (await tx.paymentIntent.deleteMany({ where: { tenantId } })).count);
        add('invoice', (await tx.invoice.deleteMany({ where: { tenantId } })).count);
        add('subscription', (await tx.subscription.deleteMany({ where: { tenantId } })).count);

        // Comptes et traces.
        add('releaseDownload', (await tx.releaseDownload.deleteMany({ where: { tenantId } })).count);
        add('refreshToken', (await tx.refreshToken.deleteMany({ where: { user: { tenantId } } })).count);
        add('auditLog', (await tx.auditLog.deleteMany({ where: { tenantId } })).count);
        add('user', (await tx.user.deleteMany({ where: { tenantId } })).count);

        await tx.tenant.delete({ where: { id: tenantId } });
        add('tenant', 1);
      },
      // La pré-purge a vidé les grosses tables ; le reste est petit, mais on
      // laisse une marge large pour les comptes très ramifiés.
      { timeout: 120_000 },
    );

    this.logger.log(`Tenant ${tenantId} hard-purged`);
    return { counts, exportPath };
  }

  /**
   * Supprime par lots les lignes renvoyées par `findIds` (plus récents d'abord
   * importe peu), jusqu'à épuisement. Retourne le total supprimé.
   */
  private async drainChunks(
    findIds: (take: number) => Promise<{ id: string }[]>,
    deleteByIds: (ids: string[]) => Promise<{ count: number }>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const rows = await findIds(TenantPurgeService.PRE_DELETE_CHUNK);
      if (rows.length === 0) break;
      const { count } = await deleteByIds(rows.map((r) => r.id));
      total += count;
      if (rows.length < TenantPurgeService.PRE_DELETE_CHUNK) break;
    }
    return total;
  }
}

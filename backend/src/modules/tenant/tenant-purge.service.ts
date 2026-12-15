import { Injectable, Logger } from '@nestjs/common';
import { rm, unlink } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { PrismaService } from '../../prisma/prisma.service';
import { RadiusClientsSyncService } from '../radius/radius-clients-sync.service';
import { RoutersService } from '../routers/routers.service';
import { resolveProofFile } from '../subscriptions/subscriptions.service';
import { RgpdExportService } from './rgpd-export.service';

// Racine du coffre à PDF, identique à `VAULT_DIR` de vouchers/ticket-vault.service.ts.
const VAULT_DIR = join('private-uploads', 'ticket-vault');
const VAULT_FILENAME_PATTERN = /^[A-Za-z0-9._-]+\.pdf$/i;
const TENANT_DIR_PATTERN = /^[A-Za-z0-9_-]+$/;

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
    private readonly radiusClientsSync: RadiusClientsSyncService,
  ) {}

  /**
   * Aperçu (dry-run) de `purgeTenant` : compte, sans rien supprimer ni muter
   * (pas de teardown WireGuard, pas d'export RGPD), le nombre de lignes qui
   * seraient effacées PAR TABLE, avec EXACTEMENT les mêmes `where` que la purge.
   *
   * ⚠️ Liste à garder synchronisée avec `purgeTenant` : toute table ajoutée ou
   * retirée là-bas (ou dont le `where` change) doit l'être ici à l'identique,
   * sinon l'aperçu ment sur ce que la purge fera réellement.
   */
  async previewPurge(
    tenantId: string,
  ): Promise<{ counts: Record<string, number>; total: number }> {
    const counts: Record<string, number> = {};
    const add = (table: string, n: number): void => {
      if (n > 0) counts[table] = n;
    };

    // Pré-purge hors transaction (session, voucher).
    add('session', await this.prisma.session.count({ where: { tenantId } }));
    add('voucher', await this.prisma.voucher.count({ where: { tenantId } }));

    // Tickets support.
    add('ticketMessage', await this.prisma.ticketMessage.count({ where: { ticket: { tenantId } } }));
    add('supportTicket', await this.prisma.supportTicket.count({ where: { tenantId } }));
    add('ticketVault', await this.prisma.ticketVault.count({ where: { tenantId } }));
    add('ticketVerifierAssignment', await this.prisma.ticketVerifierAssignment.count({ where: { tenantId } }));

    // Exploitation des routeurs.
    add('ticketOrder', await this.prisma.ticketOrder.count({ where: { tenantId } }));
    add('merchantAccount', await this.prisma.merchantAccount.count({ where: { tenantId } }));
    add('voucherBatch', await this.prisma.voucherBatch.count({ where: { tenantId } }));
    add('plan', await this.prisma.plan.count({ where: { tenantId } }));
    add('routerLinkMember', await this.prisma.routerLinkMember.count({ where: { tenantId } }));
    add('routerLink', await this.prisma.routerLink.count({ where: { tenantId } }));
    add('routerTelemetry', await this.prisma.routerTelemetry.count({ where: { router: { tenantId } } }));
    add('notification', await this.prisma.notification.count({ where: { tenantId } }));

    // Accès distant.
    add('wgAlertEpisode', await this.prisma.wgAlertEpisode.count({ where: { tenantId } }));
    add('remoteTunnelSession', await this.prisma.remoteTunnelSession.count({ where: { peer: { tenantId } } }));
    add('remotePeer', await this.prisma.remotePeer.count({ where: { tenantId } }));
    add('router', await this.prisma.router.count({ where: { tenantId } }));

    // Facturation.
    add('paymentProof', await this.prisma.paymentProof.count({ where: { invoice: { tenantId } } }));
    add('paymentIntent', await this.prisma.paymentIntent.count({ where: { tenantId } }));
    add('invoice', await this.prisma.invoice.count({ where: { tenantId } }));
    add('subscription', await this.prisma.subscription.count({ where: { tenantId } }));

    // Comptes et traces.
    add('releaseDownload', await this.prisma.releaseDownload.count({ where: { tenantId } }));
    add('refreshToken', await this.prisma.refreshToken.count({ where: { user: { tenantId } } }));
    add('emailChangeCode', await this.prisma.emailChangeCode.count({ where: { user: { tenantId } } }));
    const emails = await this.tenantUserEmails(this.prisma, tenantId);
    add('passwordResetCode', await this.prisma.passwordResetCode.count({ where: { email: { in: emails } } }));
    add('auditLog', await this.prisma.auditLog.count({ where: { tenantId } }));
    add('user', await this.prisma.user.count({ where: { tenantId } }));

    add('tenant', await this.prisma.tenant.count({ where: { id: tenantId } }));

    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    return { counts, total };
  }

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

    // Relevés AVANT la transaction (elle supprime ces lignes) ; le tunnel n'est
    // coupé qu'après le commit : une purge en échec laisse les routeurs joignables.
    const peers = await this.routers.listTenantRemotePeers(tenantId);

    // ⚠️ Toute table/`where` modifié ci-dessous doit l'être aussi dans
    // `previewPurge` (l'aperçu dry-run compte exactement les mêmes lignes).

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

    // Fichiers sur disque à supprimer après le commit (relevés dans la transaction).
    const files: { vault: string[]; proofs: string[] } = { vault: [], proofs: [] };

    await this.prisma.$transaction(
      async (tx) => {
        // Absorbe les sessions/vouchers insérés depuis la pré-purge : sinon le
        // delete de voucherBatch viole la FK RESTRICT et avorte la purge.
        add('session', (await tx.session.deleteMany({ where: { tenantId } })).count);
        add('voucher', (await tx.voucher.deleteMany({ where: { tenantId } })).count);

        files.vault = (
          await tx.ticketVault.findMany({ where: { tenantId }, select: { storagePath: true } })
        ).map((v) => v.storagePath);
        files.proofs = (
          await tx.paymentProof.findMany({ where: { invoice: { tenantId } }, select: { imageUrl: true } })
        ).map((p) => p.imageUrl);

        // Tickets support (messages avant tickets).
        add('ticketMessage', (await tx.ticketMessage.deleteMany({ where: { ticket: { tenantId } } })).count);
        add('supportTicket', (await tx.supportTicket.deleteMany({ where: { tenantId } })).count);
        add('ticketVault', (await tx.ticketVault.deleteMany({ where: { tenantId } })).count);
        add('ticketVerifierAssignment', (await tx.ticketVerifierAssignment.deleteMany({ where: { tenantId } })).count);

        // Exploitation des routeurs (sessions/vouchers déjà vidés en pré-purge).
        // Vente en ligne : les commandes référencent Plan, Router et Tenant (FK RESTRICT),
        // le compte marchand référence Tenant. À retirer avant eux.
        add('ticketOrder', (await tx.ticketOrder.deleteMany({ where: { tenantId } })).count);
        add('merchantAccount', (await tx.merchantAccount.deleteMany({ where: { tenantId } })).count);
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
        add('emailChangeCode', (await tx.emailChangeCode.deleteMany({ where: { user: { tenantId } } })).count);
        // Codes de reset indexés par e-mail (sans FK vers User) : à relever avant
        // la suppression des utilisateurs.
        const emails = await this.tenantUserEmails(tx, tenantId);
        add('passwordResetCode', (await tx.passwordResetCode.deleteMany({ where: { email: { in: emails } } })).count);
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

    // Après le commit uniquement, et best-effort : un échec ici est journalisé
    // sans faire échouer une purge déjà effective en base.
    await this.routers.teardownRemotePeers(peers);
    await this.removeTenantFiles(tenantId, files);
    try {
      // Retire de clients.conf les NAS des routeurs purgés (no-op si RADIUS désactivé).
      await this.radiusClientsSync.sync();
    } catch (err) {
      this.logger.error(`Tenant ${tenantId}: RADIUS clients sync after purge failed: ${errMessage(err)}`);
    }

    return { counts, exportPath };
  }

  private async tenantUserEmails(
    db: Pick<PrismaService, 'user'>,
    tenantId: string,
  ): Promise<string[]> {
    const users = await db.user.findMany({ where: { tenantId }, select: { email: true } });
    return users.map((u) => u.email);
  }

  /** Supprime PDF du coffre, preuves de paiement et dossier coffre du tenant. Ne lève jamais. */
  private async removeTenantFiles(
    tenantId: string,
    files: { vault: string[]; proofs: string[] },
  ): Promise<void> {
    const vaultRoot = resolve(process.cwd(), VAULT_DIR);

    for (const storagePath of files.vault) {
      const path = resolve(process.cwd(), storagePath);
      if (!path.startsWith(vaultRoot + sep) || !VAULT_FILENAME_PATTERN.test(basename(path))) {
        this.logger.warn(`Tenant ${tenantId}: vault path outside vault, file skipped`);
        continue;
      }
      await this.unlinkQuietly(tenantId, path);
    }

    for (const imageUrl of files.proofs) {
      let path: string;
      try {
        ({ path } = resolveProofFile(imageUrl));
      } catch {
        this.logger.warn(`Tenant ${tenantId}: invalid payment proof imageUrl, file skipped`);
        continue;
      }
      await this.unlinkQuietly(tenantId, path);
    }

    if (!TENANT_DIR_PATTERN.test(tenantId)) return;
    try {
      // Emporte aussi les PDF orphelins (écrits sans ligne TicketVault).
      await rm(join(vaultRoot, tenantId), { recursive: true, force: true });
    } catch (err) {
      this.logger.error(`Tenant ${tenantId}: vault directory removal failed: ${errMessage(err)}`);
    }
  }

  private async unlinkQuietly(tenantId: string, path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.logger.error(`Tenant ${tenantId}: file removal failed (${basename(path)}): ${errMessage(err)}`);
    }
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

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Export RGPD d'un tenant AVANT sa purge définitive (cf. TenantPurgeService).
 *
 * Écrit un instantané JSON durable, hors base, de toutes les données du compte
 * afin qu'un hard delete reste conforme au droit de portabilité/preuve : une
 * fois les lignes supprimées, ce fichier est la seule trace restante.
 *
 * Exclusions volontaires : aucun secret ni credential (hash de mot de passe,
 * secret TOTP, refresh tokens, credentials RouterOS/RADIUS chiffrés). Les gros
 * volumes (vouchers, sessions) sont résumés par un compteur, pas listés.
 */
@Injectable()
export class RgpdExportService {
  private readonly logger = new Logger(RgpdExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async exportTenant(tenantId: string): Promise<string> {
    const [
      tenant,
      users,
      subscription,
      invoices,
      paymentProofs,
      routers,
      remotePeers,
      voucherBatchCount,
      voucherCount,
      auditLogs,
      supportTickets,
      ticketMessages,
      notifications,
      releaseDownloads,
    ] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId } }),
      this.prisma.user.findMany({
        where: { tenantId },
        select: {
          id: true,
          tenantId: true,
          email: true,
          name: true,
          country: true,
          role: true,
          status: true,
          lastLoginAt: true,
          termsAcceptedAt: true,
          termsVersion: true,
          privacyAcceptedAt: true,
          privacyVersion: true,
          deletedAt: true,
          anonymizedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.subscription.findUnique({ where: { tenantId } }),
      this.prisma.invoice.findMany({ where: { tenantId } }),
      this.prisma.paymentProof.findMany({
        where: { invoice: { tenantId } },
        select: { id: true, invoiceId: true, method: true, imageUrl: true, createdAt: true },
      }),
      this.prisma.router.findMany({
        where: { tenantId },
        select: {
          id: true,
          identity: true,
          alias: true,
          model: true,
          localAddress: true,
          mode: true,
          health: true,
          lastHeartbeat: true,
          createdAt: true,
          updatedAt: true,
          deletedAt: true,
        },
      }),
      this.prisma.remotePeer.findMany({
        where: { tenantId },
        select: {
          id: true,
          routerId: true,
          wgIp: true,
          allocatedPort: true,
          endpoint: true,
          status: true,
          provisionedAt: true,
          revokedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.voucherBatch.count({ where: { tenantId } }),
      this.prisma.voucher.count({ where: { tenantId } }),
      this.prisma.auditLog.findMany({ where: { tenantId } }),
      this.prisma.supportTicket.findMany({
        where: { tenantId },
        select: {
          id: true,
          userId: true,
          subject: true,
          status: true,
          priority: true,
          slaDeadlineAt: true,
          firstReplyAt: true,
          satisfactionScore: true,
          closedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.ticketMessage.findMany({
        where: { ticket: { tenantId } },
        select: {
          id: true,
          ticketId: true,
          userId: true,
          body: true,
          isAdmin: true,
          createdAt: true,
        },
      }),
      this.prisma.notification.findMany({
        where: { tenantId },
        select: {
          id: true,
          type: true,
          title: true,
          body: true,
          voucherId: true,
          routerId: true,
          readAt: true,
          pushSentAt: true,
          createdAt: true,
        },
      }),
      this.prisma.releaseDownload.findMany({
        where: { tenantId },
        select: {
          id: true,
          releaseId: true,
          userId: true,
          downloadedAt: true,
        },
      }),
    ]);

    const snapshot = {
      exportedAt: new Date().toISOString(),
      tenantId,
      tenant,
      users,
      subscription,
      invoices,
      paymentProofs,
      routers,
      remotePeers,
      vouchers: { batchCount: voucherBatchCount, voucherCount },
      auditLogs,
      supportTickets,
      ticketMessages,
      notifications,
      releaseDownloads,
    };

    const dir = this.config.get('TENANT_EXPORT_DIR', { infer: true });
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = resolve(dir, `tenant-${tenantId}-${stamp}.json.enc`);
    const ciphertext = this.crypto.encrypt(JSON.stringify(snapshot, null, 2));
    await writeFile(filePath, ciphertext, { encoding: 'utf8', mode: 0o600 });

    const digest = createHash('sha256').update(ciphertext, 'utf8').digest('hex');
    const checksumPath = `${filePath}.sha256`;
    await writeFile(checksumPath, `${digest}  ${basename(filePath)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });

    this.logger.log(`RGPD export written for tenant ${tenantId}: ${filePath}`);
    return filePath;
  }
}

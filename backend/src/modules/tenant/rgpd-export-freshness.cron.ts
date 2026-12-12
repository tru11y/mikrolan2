import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { TenantStatus } from '@prisma/client';
import * as Sentry from '@sentry/node';
import { readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';

/** Ré-alerte au plus toutes les 6 h tant que les exports restent périmés. */
const REALERT_AFTER_MS = 6 * 3_600_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Détection proactive d'une panne silencieuse du sous-système d'export RGPD.
 *
 * `RgpdExportService` écrit des exports chiffrés (`tenant-<id>-<ISO>.json.enc`)
 * et `RgpdRetentionCron` les purge. La rétention et la synchro S3 côté ops
 * détectent l'absence du DOSSIER, mais pas le cas où le dossier existe et
 * n'est tout simplement plus alimenté (export en échec silencieux) alors que
 * des tenants actifs devraient générer des exports.
 *
 * Ce cron quotidien lit (lecture seule, ne supprime rien) la fraîcheur du
 * fichier d'export le PLUS RÉCENT. Si cet âge dépasse `RGPD_EXPORT_MAX_AGE_DAYS`
 * — ou si aucun export n'existe — ET qu'il reste des tenants actifs, il alerte.
 * Zéro tenant actif → rien à exporter, aucune alerte.
 *
 * Canal d'alerte identique au reste des alertes ops (`WireGuardOrphanAlertService`,
 * `OpsHealthAlertCron`) : MailService vers ALERT_EMAIL + Sentry, avec le même
 * verrou de ré-alerte pour ne pas inonder la boîte.
 */
@Injectable()
export class RgpdExportFreshnessCron {
  private static readonly ENC_SUFFIX = '.json.enc';

  private readonly logger = new Logger(RgpdExportFreshnessCron.name);
  private lastAlertAt: number | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Cron('30 4 * * *')
  async run(): Promise<void> {
    try {
      await this.check(Date.now());
    } catch (err) {
      this.logger.error(
        'RGPD export freshness check failed',
        err instanceof Error ? err.stack : String(err),
      );
      Sentry.captureException(err);
    }
  }

  async check(nowMs: number): Promise<{ activeTenants: number; alerted: boolean }> {
    const activeTenants = await this.prisma.tenant.count({
      where: { status: TenantStatus.ACTIVE, deletedAt: null },
    });

    // Aucun tenant actif → aucun export attendu, silence légitime.
    if (activeTenants === 0) {
      this.lastAlertAt = null;
      return { activeTenants, alerted: false };
    }

    const latestMs = await this.latestExportMtime();
    const maxAgeDays = this.config.get('RGPD_EXPORT_MAX_AGE_DAYS', { infer: true });
    const ageDays = latestMs === null ? null : Math.floor((nowMs - latestMs) / DAY_MS);
    const stale = latestMs === null || nowMs - latestMs > maxAgeDays * DAY_MS;

    // Métrique : fraîcheur publiée à chaque passage (fallback logger structuré).
    this.logger.log({
      event: 'RGPD_EXPORT_FRESHNESS',
      activeTenants,
      ageDays,
      maxAgeDays,
    });

    if (!stale) {
      this.lastAlertAt = null;
      return { activeTenants, alerted: false };
    }
    if (this.lastAlertAt !== null && nowMs - this.lastAlertAt < REALERT_AFTER_MS) {
      return { activeTenants, alerted: false };
    }
    this.lastAlertAt = nowMs;

    const age = ageDays === null ? 'aucun export présent' : `dernier export il y a ${ageDays}j`;
    const msg =
      `Aucun export RGPD frais (${age}, seuil ${maxAgeDays}j) alors que ${activeTenants} ` +
      `tenant(s) actif(s) existent — le sous-système d'export est probablement en panne silencieuse.`;
    this.logger.error({ errorCode: 'RGPD_EXPORT_STALE', activeTenants, ageDays, maxAgeDays });
    Sentry.captureMessage(`RGPD_EXPORT_STALE: ${msg}`, {
      level: 'error',
      tags: { errorCode: 'RGPD_EXPORT_STALE', domain: 'rgpd' },
      extra: { activeTenants, ageDays, maxAgeDays },
    });

    const to = this.config.get('ALERT_EMAIL', { infer: true });
    if (to) await this.mail.sendAlert(to, 'Exports RGPD périmés', msg);

    return { activeTenants, alerted: true };
  }

  /** mtime (ms) de l'export le plus récent, ou null si le dossier est vide/absent. */
  private async latestExportMtime(): Promise<number | null> {
    const dir = this.exportDir();
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return null;
      throw err;
    }

    let latest: number | null = null;
    for (const name of entries) {
      if (!this.isExportFile(name)) continue;
      try {
        const info = await stat(resolve(dir, name));
        if (!info.isFile()) continue;
        if (latest === null || info.mtimeMs > latest) latest = info.mtimeMs;
      } catch {
        continue;
      }
    }
    return latest;
  }

  private isExportFile(name: string): boolean {
    return name.startsWith('tenant-') && name.endsWith(RgpdExportFreshnessCron.ENC_SUFFIX);
  }

  private exportDir(): string {
    return process.env.TENANT_EXPORT_DIR ?? './exports';
  }
}

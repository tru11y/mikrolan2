import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { readdir, stat, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * Rétention des exports RGPD écrits par RgpdExportService.
 *
 * Ces exports (`tenant-<id>-<ISO>.json`) sont la seule trace après hard delete,
 * mais contiennent des données personnelles : les garder indéfiniment contredit
 * la minimisation RGPD. Ce cron quotidien supprime ceux dont l'âge dépasse
 * `RGPD_EXPORT_RETENTION_DAYS` (défaut 90 jours).
 */
@Injectable()
export class RgpdRetentionCron {
  private readonly logger = new Logger(RgpdRetentionCron.name);

  @Cron('15 4 * * *')
  async purgeExpiredExports(): Promise<void> {
    const dir = process.env.TENANT_EXPORT_DIR ?? './exports';
    const retentionDays = this.retentionDays();
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;

    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        this.logger.log(`RGPD retention: export dir absent (${dir}), rien à faire`);
        return;
      }
      this.logger.error(
        `RGPD retention: lecture dossier échouée (${dir}): ${err instanceof Error ? err.message : err}`,
      );
      return;
    }

    let deleted = 0;
    for (const name of entries) {
      if (!this.isExportFile(name)) continue;
      const filePath = resolve(dir, name);
      try {
        const info = await stat(filePath);
        if (!info.isFile()) continue;
        if (info.mtimeMs >= cutoff) continue;
        await unlink(filePath);
        deleted += 1;
      } catch (err) {
        this.logger.error(
          `RGPD retention: suppression échouée (${name}): ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    this.logger.log(
      `RGPD retention: ${deleted} export(s) supprimé(s) (> ${retentionDays}j) dans ${dir}`,
    );
  }

  private isExportFile(name: string): boolean {
    return name.startsWith('tenant-') && name.endsWith('.json');
  }

  private retentionDays(): number {
    const raw = Number(process.env.RGPD_EXPORT_RETENTION_DAYS);
    return Number.isFinite(raw) && raw > 0 ? raw : 90;
  }
}

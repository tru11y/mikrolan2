import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { readdir, stat, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { AppConfig } from '../../config/configuration';

/**
 * Rétention des exports RGPD écrits par RgpdExportService.
 *
 * Les exports (`tenant-<id>-<ISO>.json.enc` + sidecar `.sha256`) sont la seule
 * trace après hard delete, mais contiennent des données personnelles : les
 * garder indéfiniment contredit la minimisation / limitation de conservation
 * RGPD (et remplit le disque). Ce cron quotidien supprime ceux dont l'âge
 * dépasse `RGPD_EXPORT_RETENTION_DAYS` (défaut 30 jours), sidecar compris.
 */
@Injectable()
export class RgpdRetentionCron {
  private static readonly ENC_SUFFIX = '.json.enc';
  private static readonly SIDECAR_SUFFIX = '.sha256';

  private readonly logger = new Logger(RgpdRetentionCron.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  @Cron('15 4 * * *')
  async purgeExpiredExports(): Promise<void> {
    const dir = this.exportDir();
    const retentionDays = this.retentionDays();
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;

    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        this.logger.log(`RGPD retention: dossier d'exports absent (${dir}), rien à faire`);
        return;
      }
      this.logger.error(
        `RGPD retention: lecture du dossier échouée (${dir}): ${this.message(err)}`,
      );
      return;
    }

    let deleted = 0;
    let freedBytes = 0;
    for (const name of entries) {
      if (!this.isExportFile(name)) continue;
      const filePath = resolve(dir, name);
      try {
        const info = await stat(filePath);
        if (!info.isFile()) continue;
        if (info.mtimeMs >= cutoff) continue;
        await unlink(filePath);
        deleted += 1;
        freedBytes += info.size;
      } catch (err) {
        this.logger.error(`RGPD retention: suppression échouée (${name}): ${this.message(err)}`);
        continue;
      }
      freedBytes += await this.removeSidecar(dir, name);
    }

    this.logger.log(
      `RGPD retention: ${deleted} export(s) supprimé(s) (> ${retentionDays}j), ` +
        `${freedBytes} octet(s) libéré(s) dans ${dir}`,
    );
  }

  /** Supprime le sidecar `.sha256` associé à un export; renvoie les octets libérés. */
  private async removeSidecar(dir: string, exportName: string): Promise<number> {
    const sidecar = `${exportName}${RgpdRetentionCron.SIDECAR_SUFFIX}`;
    const sidecarPath = resolve(dir, sidecar);
    try {
      const info = await stat(sidecarPath);
      if (!info.isFile()) return 0;
      await unlink(sidecarPath);
      return info.size;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return 0;
      this.logger.error(`RGPD retention: sidecar non supprimé (${sidecar}): ${this.message(err)}`);
      return 0;
    }
  }

  private isExportFile(name: string): boolean {
    return name.startsWith('tenant-') && name.endsWith(RgpdRetentionCron.ENC_SUFFIX);
  }

  private exportDir(): string {
    return this.config.get('TENANT_EXPORT_DIR', { infer: true });
  }

  private retentionDays(): number {
    const raw = Number(process.env.RGPD_EXPORT_RETENTION_DAYS);
    return Number.isFinite(raw) && raw > 0 ? raw : 30;
  }

  private message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}

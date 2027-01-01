import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import { rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { AppConfig } from '../../config/configuration';
import { MailService } from '../mail/mail.service';

// Non vide : un fichier de 0 octet passe même sur un disque plein.
const PROBE_CONTENT = Buffer.alloc(4096);

/**
 * Vérifie au démarrage puis chaque jour que le répertoire des exports RGPD est inscriptible : sans
 * cela, toute purge de compte échoue (EROFS déjà vécu avec ProtectSystem=strict).
 * Le démarrage se contente de journaliser ; e-mail et Sentry partent au passage quotidien, pour ne
 * pas répéter l'alerte à chaque redémarrage.
 *
 * L'âge du dernier export ne dit rien : un export n'est créé qu'à la purge d'un
 * tenant, il est normal de n'en avoir aucun pendant des semaines.
 */
@Injectable()
export class RgpdExportWritableCron implements OnApplicationBootstrap {
  private readonly logger = new Logger(RgpdExportWritableCron.name);

  constructor(
    private readonly mail: MailService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    void this.check({ notify: false });
  }

  @Cron('30 4 * * *')
  async run(): Promise<void> {
    try {
      await this.check({ notify: true });
    } catch (err) {
      this.logger.error(
        'RGPD export directory check failed',
        err instanceof Error ? err.stack : String(err),
      );
      Sentry.captureException(err);
    }
  }

  async check({ notify }: { notify: boolean }): Promise<{ writable: boolean }> {
    const failure = await this.probe();
    if (failure === null) return { writable: true };

    this.logger.error({ errorCode: 'RGPD_EXPORT_DIR_UNWRITABLE', failure });
    if (notify) await this.alert(failure);

    return { writable: false };
  }

  private async alert(failure: string): Promise<void> {
    const msg = `Le répertoire des exports RGPD n'est pas inscriptible (${failure}) : les purges de compte échoueront.`;
    Sentry.captureMessage(`RGPD_EXPORT_DIR_UNWRITABLE: ${msg}`, {
      level: 'error',
      tags: { errorCode: 'RGPD_EXPORT_DIR_UNWRITABLE', domain: 'rgpd' },
    });

    const to = this.config.get('ALERT_EMAIL', { infer: true });
    if (to) await this.mail.sendAlert(to, "Répertoire d'exports RGPD non inscriptible", msg);
  }

  /**
   * Code d'erreur si l'export ne pourrait pas écrire, null sinon. L'export crée le répertoire
   * absent (`mkdir` récursif) : on sonde alors le premier ancêtre existant, sans rien créer,
   * pour que la sauvegarde hors site continue de voir sa disparition.
   */
  private async probe(): Promise<string | null> {
    let dir = resolve(process.env.TENANT_EXPORT_DIR ?? './exports');
    // Fichier ignoré par la rétention (motif `tenant-*.json.enc`) et exclu de la synchro S3.
    let file: string | null = null;
    try {
      while (!(await this.isPresent(dir)) && dirname(dir) !== dir) dir = dirname(dir);
      file = resolve(dir, '.write-probe');
      await writeFile(file, PROBE_CONTENT);
      return null;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code ?? 'erreur inconnue';
    } finally {
      if (file !== null) await rm(file, { force: true }).catch(() => undefined);
    }
  }

  private async isPresent(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  }
}

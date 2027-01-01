import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import { rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { AppConfig } from '../../config/configuration';
import { MailService } from '../mail/mail.service';

// Non vide : un fichier de 0 octet passe même sur un disque plein.
const PROBE_CONTENT = Buffer.alloc(4096);

/**
 * Vérifie au démarrage puis chaque jour que le répertoire des exports RGPD est inscriptible : sans
 * cela, toute purge de compte échoue (EROFS déjà vécu avec ProtectSystem=strict).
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

  /** Sans attendre : un envoi de mail lent ne doit pas retarder le démarrage. */
  onApplicationBootstrap(): void {
    void this.run();
  }

  @Cron('30 4 * * *')
  async run(): Promise<void> {
    try {
      await this.check();
    } catch (err) {
      this.logger.error(
        'RGPD export directory check failed',
        err instanceof Error ? err.stack : String(err),
      );
      Sentry.captureException(err);
    }
  }

  async check(): Promise<{ alerted: boolean }> {
    const failure = await this.probe();
    if (failure === null) return { alerted: false };

    const msg = `Le répertoire des exports RGPD n'est pas inscriptible (${failure}) : les purges de compte échoueront.`;
    this.logger.error({ errorCode: 'RGPD_EXPORT_DIR_UNWRITABLE', failure });
    Sentry.captureMessage(`RGPD_EXPORT_DIR_UNWRITABLE: ${msg}`, {
      level: 'error',
      tags: { errorCode: 'RGPD_EXPORT_DIR_UNWRITABLE', domain: 'rgpd' },
    });

    const to = this.config.get('ALERT_EMAIL', { infer: true });
    if (to) await this.mail.sendAlert(to, "Répertoire d'exports RGPD non inscriptible", msg);

    return { alerted: true };
  }

  /**
   * Code d'erreur si l'écriture échoue, null sinon. Le répertoire n'est pas recréé :
   * sa disparition est une anomalie que la sauvegarde hors site doit aussi voir.
   */
  private async probe(): Promise<string | null> {
    const dir = process.env.TENANT_EXPORT_DIR ?? './exports';
    // Hors du motif `tenant-*.json.enc` : ni la rétention ni la synchro ne le prennent.
    const file = resolve(dir, '.write-probe');
    try {
      await writeFile(file, PROBE_CONTENT);
      return null;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code ?? 'erreur inconnue';
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }
}

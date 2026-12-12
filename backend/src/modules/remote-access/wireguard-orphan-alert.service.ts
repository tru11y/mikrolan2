import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import type { AppConfig } from '../../config/configuration';
import { MailService } from '../mail/mail.service';
import { WireGuardReconciler } from './wireguard-reconciler.service';

/** Ré-alerte au plus toutes les 6 h tant que le backlog reste au-dessus du seuil. */
const REALERT_AFTER_MS = 6 * 3_600_000;

/**
 * Observabilité des peers WireGuard orphelins : chaque heure, publie le backlog
 * courant (métrique via logger structuré — le projet n'embarque pas prom-client)
 * et alerte si ce backlog dépasse un seuil configurable.
 *
 * La purge reste assurée par la boucle `WireGuardReconciler.reconcile()` ; ce
 * service n'altère rien (lecture seule via `countOrphans`). Un backlog > seuil
 * signale donc que la purge n'aboutit pas (wg indisponible ou `removePeer` en
 * échec répété), seul cas réellement actionnable.
 *
 * Canal d'alerte identique au reste des alertes ops (`OpsHealthAlertCron`,
 * `WgStaleAlertService`) : MailService vers ALERT_EMAIL + Sentry, avec le même
 * verrou de ré-alerte pour ne pas inonder la boîte.
 */
@Injectable()
export class WireGuardOrphanAlertService {
  private readonly logger = new Logger(WireGuardOrphanAlertService.name);
  private lastAlertAt: number | null = null;

  constructor(
    private readonly reconciler: WireGuardReconciler,
    private readonly mail: MailService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async run(): Promise<void> {
    try {
      await this.check(Date.now());
    } catch (err) {
      this.logger.error(
        'WG orphan observability check failed',
        err instanceof Error ? err.stack : String(err),
      );
      Sentry.captureException(err);
    }
  }

  async check(nowMs: number): Promise<{ orphans: number; alerted: boolean }> {
    const orphans = await this.reconciler.countOrphans();
    const threshold = this.config.get('WG_ORPHAN_ALERT_THRESHOLD', { infer: true });

    // Métrique : compteur de backlog publié à chaque passage (fallback logger).
    this.logger.log({ event: 'WG_ORPHAN_BACKLOG', orphans, threshold });

    if (orphans <= threshold) {
      this.lastAlertAt = null;
      return { orphans, alerted: false };
    }
    if (this.lastAlertAt !== null && nowMs - this.lastAlertAt < REALERT_AFTER_MS) {
      return { orphans, alerted: false };
    }
    this.lastAlertAt = nowMs;

    const msg = `${orphans} peers WireGuard orphelins subsistent sur l'interface (seuil ${threshold}) — la réconciliation ne parvient pas à les purger (wg indisponible ou removePeer en échec ?).`;
    this.logger.error({ errorCode: 'WG_ORPHAN_BACKLOG_HIGH', orphans, threshold });
    Sentry.captureMessage(`WG_ORPHAN_BACKLOG_HIGH: ${msg}`, {
      level: 'error',
      tags: { errorCode: 'WG_ORPHAN_BACKLOG_HIGH', domain: 'wireguard' },
      extra: { orphans, threshold },
    });

    const to = this.config.get('ALERT_EMAIL', { infer: true });
    if (to) await this.mail.sendAlert(to, 'Peers WireGuard orphelins', msg);

    return { orphans, alerted: true };
  }
}

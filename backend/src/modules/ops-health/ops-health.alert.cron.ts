import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import { MailService } from '../mail/mail.service';
import type { AppConfig } from '../../config/configuration';
import { OpsHealthService } from './ops-health.service';

const REALERT_AFTER_MS = 6 * 3_600_000;

@Injectable()
export class OpsHealthAlertCron {
  private readonly logger = new Logger(OpsHealthAlertCron.name);
  private lastAlertAt = 0;
  private lastApiAlertAt = 0;

  constructor(
    private readonly health: OpsHealthService,
    private readonly mail: MailService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async checkExpiry(): Promise<void> {
    try {
      const h = await this.health.getExpiryHealth();
      if (h.level !== 'RED') {
        this.lastAlertAt = 0;
        return;
      }
      const now = Date.now();
      if (now - this.lastAlertAt < REALERT_AFTER_MS) return;
      this.lastAlertAt = now;
      const msg = `${h.pendingOnline} tickets expirés non appliqués sur le routeur (plus ancien : ${h.oldestPendingMinutes} min)`;
      this.logger.error({ errorCode: 'EXPIRY_PENDING_STUCK', pendingOnline: h.pendingOnline, pendingOffline: h.pendingOffline });
      Sentry.captureMessage(`EXPIRY_PENDING_STUCK: ${msg}`, {
        level: 'fatal',
        tags: { errorCode: 'EXPIRY_PENDING_STUCK', domain: 'voucher-expiry' },
        extra: {
          pendingOnline: h.pendingOnline,
          pendingOffline: h.pendingOffline,
          oldestPendingMinutes: h.oldestPendingMinutes,
          appliedLast24h: h.appliedLast24h,
          lastExpiredAt: h.lastExpiredAt,
        },
      });
      const to = this.config.get('ALERT_EMAIL', { infer: true });
      if (to) await this.mail.sendAlert(to, 'Tickets expirés bloqués', msg);
    } catch (err) {
      this.logger.error('Expiry health check failed', err instanceof Error ? err.stack : String(err));
      Sentry.captureException(err);
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async checkRouterApi(): Promise<void> {
    try {
      const h = await this.health.getRouterApiHealth();
      if (h.level !== 'ORANGE') {
        this.lastApiAlertAt = 0;
        return;
      }
      const now = Date.now();
      if (now - this.lastApiAlertAt < REALERT_AFTER_MS) return;
      this.lastApiAlertAt = now;
      const names = h.routers.map((r) => `${r.name} (${r.syncFailCount} échecs)`).join(', ');
      const msg = `${h.degraded} routeur(s) avec API RouterOS injoignable malgré un tunnel WireGuard actif : ${names}`;
      this.logger.warn({ errorCode: 'ROUTER_API_UNREACHABLE', degraded: h.degraded });
      Sentry.captureMessage(`ROUTER_API_UNREACHABLE: ${msg}`, {
        level: 'warning',
        tags: { errorCode: 'ROUTER_API_UNREACHABLE', domain: 'router-api' },
        extra: { degraded: h.degraded, routers: h.routers },
      });
      const to = this.config.get('ALERT_EMAIL', { infer: true });
      if (to) await this.mail.sendAlert(to, 'API routeur injoignable', msg);
    } catch (err) {
      this.logger.error('Router API health check failed', err instanceof Error ? err.stack : String(err));
      Sentry.captureException(err);
    }
  }
}

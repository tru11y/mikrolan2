import { Injectable, Logger } from '@nestjs/common';

/**
 * Émetteur d'alertes opérationnelles vers un webhook externe (Slack/Discord/
 * generic incoming webhook), pour les pannes d'infrastructure qui n'ont pas de
 * destinataire mobile : un sync RADIUS qui n'a pas pu être poussé à FreeRADIUS,
 * un tunnel PRO qui tombe anormalement. C'est volontairement distinct de
 * NotificationsService (push Expo tenant-scopé, destiné aux utilisateurs de
 * l'app) : ici la cible est l'exploitant, et le canal est un webhook configuré
 * par l'environnement, pas des tokens d'appareils.
 *
 * Inerte si `ALERT_WEBHOOK_URL` est absent : strictement no-op, aucun log
 * bruyant (c'est l'état par défaut hors prod). Anti-spam : cooldown par clé
 * d'alerte, pour ne pas marteler le webhook quand la même panne se répète.
 */

/** Timeout du POST webhook : une alerte ne doit jamais bloquer le chemin appelant. */
export const ALERT_TIMEOUT_MS = 5_000;
/** Fenêtre de déduplication par défaut : une même clé n'est renvoyée qu'une fois par fenêtre. */
export const DEFAULT_ALERT_COOLDOWN_MS = 5 * 60 * 1000;

export interface AlertPayload {
  key: string;
  title: string;
  body: string;
  context?: Record<string, unknown>;
  timestamp: string;
}

@Injectable()
export class AlertService {
  private readonly logger = new Logger(AlertService.name);
  private readonly webhookUrl: string | undefined;
  private readonly cooldownMs: number;
  // Dernier envoi effectif par clé (horodatage epoch ms). En mémoire du process :
  // au redémarrage la dédup repart à zéro (acceptable — au pire une alerte de plus).
  private readonly lastSentAt = new Map<string, number>();

  constructor() {
    const url = process.env['ALERT_WEBHOOK_URL']?.trim();
    this.webhookUrl = url ? url : undefined;
    const rawCooldown = Number.parseInt(process.env['ALERT_COOLDOWN_MS'] ?? '', 10);
    this.cooldownMs =
      Number.isFinite(rawCooldown) && rawCooldown > 0 ? rawCooldown : DEFAULT_ALERT_COOLDOWN_MS;
  }

  /** `true` si un webhook est configuré ; sinon toute émission est un no-op. */
  get enabled(): boolean {
    return this.webhookUrl !== undefined;
  }

  /**
   * Émet une alerte. Retourne `true` si elle a été envoyée, `false` si elle a
   * été supprimée (pas de webhook configuré, ou cooldown en cours sur la clé).
   * Ne lève jamais : une panne d'alerting ne doit pas casser le chemin appelant.
   */
  async emit(
    key: string,
    title: string,
    body: string,
    context?: Record<string, unknown>,
  ): Promise<boolean> {
    if (this.webhookUrl === undefined) return false;

    const now = Date.now();
    const last = this.lastSentAt.get(key);
    if (last !== undefined && now - last < this.cooldownMs) return false;

    // Réserve le créneau AVANT l'await : deux émissions concurrentes de la même
    // clé ne partent pas en double. En cas d'échec réseau on relâche le créneau
    // pour autoriser une nouvelle tentative au prochain évènement.
    this.lastSentAt.set(key, now);

    const payload: AlertPayload = {
      key,
      title,
      body,
      ...(context ? { context } : {}),
      timestamp: new Date(now).toISOString(),
    };

    try {
      await this.post(this.webhookUrl, payload);
      return true;
    } catch (err) {
      if (last === undefined) this.lastSentAt.delete(key);
      else this.lastSentAt.set(key, last);
      this.logger.warn(
        `Alert webhook failed (key=${key}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private async post(url: string, payload: AlertPayload): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ALERT_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

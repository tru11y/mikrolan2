import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, SessionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import { AlertService } from '../alerting/alert.service';
import { removeHotspotActiveByUser } from '../../common/routeros/hotspot.ops';
import type { AppConfig } from '../../config/configuration';

/**
 * Coupure active d'une session hotspot via l'API RouterOS
 * (`/ip/hotspot/active/remove`) quand le quota est épuisé. C'est le mécanisme
 * PRINCIPAL : le CoA RADIUS (RFC 5176) est une impasse pour le hotspot MikroTik
 * — testé 2× en prod, RouterOS répond toujours `Disconnect-NAK / Error-Cause
 * 406 Unsupported-Extension`, même avec Acct-Session-Id. Le vrai levier est
 * l'API RouterOS.
 *
 * Best-effort PAR ROUTEUR : un routeur injoignable n'interrompt pas les autres
 * (log-and-continue). La connexion au routeur est acquise via
 * `RemoteRouterService.run` — EXACTEMENT le mécanisme que `SessionsService`
 * réutilise (pool, creds `Router.credEncrypted` déchiffrées AES-256-GCM,
 * adresse tunnel `RemotePeer.wgIp`). Indépendant de `RADIUS_COA_ENABLED` :
 * fonctionne même CoA off. Gaté par `RADIUS_ACTIVE_DISCONNECT_ENABLED`
 * (défaut true) pour un kill-switch d'urgence.
 */
@Injectable()
export class RadiusActiveDisconnectService {
  private readonly logger = new Logger(RadiusActiveDisconnectService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly remote: RemoteRouterService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly alerts: AlertService,
  ) {}

  private get enabled(): boolean {
    return this.config.get('RADIUS_ACTIVE_DISCONNECT_ENABLED', { infer: true });
  }

  /** Coupe le voucher sur tous les routeurs où il a une session active. */
  async disconnectVoucherEverywhere(voucherId: string): Promise<void> {
    await this.disconnect(
      { voucherId, status: SessionStatus.ACTIVE },
      `voucherId=${voucherId}`,
    );
  }

  /**
   * Quota partagé du lien épuisé : coupe TOUTES les sessions actives de TOUS les
   * vouchers du lien (best-effort par routeur, comme pour un voucher).
   */
  async disconnectLinkEverywhere(linkId: string): Promise<void> {
    await this.disconnect(
      { status: SessionStatus.ACTIVE, voucher: { linkId } },
      `linkId=${linkId}`,
    );
  }

  private async disconnect(
    where: Prisma.SessionWhereInput,
    label: string,
  ): Promise<void> {
    const sessions = await this.prisma.session.findMany({
      where,
      select: {
        routerId: true,
        voucher: { select: { code: true } },
      },
    });
    if (sessions.length === 0) return;

    if (!this.enabled) {
      this.logger.log(
        `active-disconnect disabled (RADIUS_ACTIVE_DISCONNECT_ENABLED=false) — skip ${label} routers=${
          new Set(sessions.map((s) => s.routerId)).size
        }`,
      );
      return;
    }

    // Un code voucher peut avoir plusieurs sessions sur le même routeur
    // (plusieurs appareils) et le lien regroupe plusieurs vouchers : on
    // dédoublonne les codes PAR ROUTEUR, puis une seule connexion par routeur.
    const byRouter = new Map<string, Set<string>>();
    for (const s of sessions) {
      const codes = byRouter.get(s.routerId) ?? new Set<string>();
      codes.add(s.voucher.code);
      byRouter.set(s.routerId, codes);
    }

    const failedRouters = new Set<string>();
    for (const [routerId, codes] of byRouter) {
      try {
        const { total, notFound } = await this.remote.run(
          routerId,
          async (c) => {
            let total = 0;
            const notFound: string[] = [];
            for (const code of codes) {
              const removed = await removeHotspotActiveByUser(c, code);
              total += removed;
              // Quota épuisé côté DB mais aucune session active correspondante
              // sur le routeur : la coupure ne mord sur rien → conso possible
              // non interrompue (fuite). On remonte le code pour alerter.
              if (removed === 0) notFound.push(code);
            }
            return { total, notFound };
          },
          { retries: 1 },
        );
        this.logger.log(
          `active-disconnect ${label} router=${routerId} removed=${total}`,
        );
        if (notFound.length > 0) {
          this.reportMissingSessions(routerId, notFound);
        }
      } catch (err) {
        // Best-effort : un routeur injoignable/refusant n'arrête pas les autres.
        this.logger.warn(
          `active-disconnect failed ${label} router=${routerId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        failedRouters.add(routerId);
      }
    }

    if (failedRouters.size > 0) {
      this.reportFailures(label, byRouter.size, failedRouters);
    }
  }

  /**
   * Alerte agrégée (une par appel) sur les routeurs où la coupure API a échoué,
   * via le canal d'alerting existant (cooldown par clé). La clé inclut la liste
   * triée des routeurs → même panne répétée = même clé = rate-limitée. On ne
   * logge que des routerId — jamais de secret ni de code voucher. Best-effort
   * absolu : jamais d'exception propagée à la boucle.
   */
  private reportFailures(
    label: string,
    totalRouters: number,
    failedRouters: Set<string>,
  ): void {
    try {
      const routers = [...failedRouters].sort();
      this.logger.warn({
        event: 'radius.active_disconnect_failures',
        label,
        failedRouters: routers.length,
        totalRouters,
        routers,
      });
      void this.alerts.emit(
        `radius.active-disconnect-failed:${routers.join(',')}`,
        'Coupure API RouterOS en échec : routeurs injoignables',
        `${routers.length}/${totalRouters} routeur(s) injoignables ou ont refusé la coupure hotspot via l'API (${label}). Routeurs concernés : ${routers.join(', ')}.`,
        { label, failedRouters: routers.length, totalRouters, routers },
      );
    } catch (err) {
      this.logger.warn(
        `active-disconnect failure alert emission error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Alerte « fuite conso possible » : la coupure API a bien joint le routeur mais
   * n'a trouvé AUCUNE session hotspot active pour un code dont le quota est pourtant
   * épuisé (removeHotspotActiveByUser → 0). Cas suspect : la session DB est marquée
   * ACTIVE mais le routeur ne la connaît plus (désync état), la conso peut continuer
   * sans être coupée. Une alerte par code (clé routeur:code → dédup par cooldown).
   * Best-effort absolu : jamais d'exception propagée à la boucle.
   */
  private reportMissingSessions(routerId: string, codes: string[]): void {
    try {
      for (const code of codes) {
        this.logger.warn({
          event: 'radius.active_disconnect_session_missing',
          routerId,
          code,
        });
        void this.alerts.emit(
          `radius.active-disconnect-missing:${routerId}:${code}`,
          'Coupure quota : session hotspot introuvable',
          `coupure quota: session hotspot introuvable pour ${code} sur routeur ${routerId} (fuite conso possible)`,
          { routerId, code },
        );
      }
    } catch (err) {
      this.logger.warn(
        `active-disconnect missing-session alert emission error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

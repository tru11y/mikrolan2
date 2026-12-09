import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { Prisma, SessionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { AlertService } from '../alerting/alert.service';
import type { AppConfig } from '../../config/configuration';

/** Port standard CoA / Disconnect-Messages (RFC 5176). */
const COA_PORT = 3799;
/** Budget d'un `radclient` par NAS : au-delà le NAS est considéré injoignable. */
const RADCLIENT_TIMEOUT_MS = 5_000;

/** Dernier épisode d'échecs CoA observé, exposé pour l'observabilité (ops-health). */
export interface CoaFailureSnapshot {
  /** Horodatage ISO du dernier appel `disconnect*` ayant produit au moins un échec. */
  at: string;
  /** Portée de l'appel (voucherId=… ou linkId=…). */
  label: string;
  /** Nombre de NAS distincts ayant échoué. */
  failedNas: number;
  /** Nombre de NAS distincts ciblés. */
  totalNas: number;
  /** IP des NAS en échec (jamais de secret ni de code voucher). */
  nas: string[];
}

/** Marqueur pour une session dont on ne connaît pas l'IP du NAS. */
const UNKNOWN_NAS = '(adresse inconnue)';

/**
 * Change-of-Authorization : déconnexion active d'un voucher sur TOUS les NAS où
 * il a une session ouverte (quota partagé épuisé). Best-effort par NAS — un NAS
 * injoignable n'empêche pas les autres (log-and-continue). Désactivé par défaut
 * (`RADIUS_COA_ENABLED=false`) : no-op loggé tant que l'infra radclient n'est pas
 * déployée.
 */
@Injectable()
export class RadiusCoaService {
  private readonly logger = new Logger(RadiusCoaService.name);
  /** Dernier épisode d'échecs CoA (en mémoire ; remis à zéro au redémarrage). */
  private lastFailure: CoaFailureSnapshot | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly alerts: AlertService,
  ) {}

  private get enabled(): boolean {
    return this.config.get('RADIUS_COA_ENABLED', { infer: true });
  }

  /** Dernier épisode d'échecs CoA, ou `null` si aucun depuis le démarrage. */
  coaFailureSnapshot(): CoaFailureSnapshot | null {
    return this.lastFailure;
  }

  async disconnectVoucherEverywhere(voucherId: string): Promise<void> {
    await this.disconnect(
      { voucherId, status: SessionStatus.ACTIVE },
      `voucherId=${voucherId}`,
    );
  }

  /**
   * Quota partagé du lien épuisé : déconnecte TOUTES les sessions actives de
   * TOUS les vouchers du lien (best-effort par NAS, comme pour un voucher).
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
        acctSessionId: true,
        ipAddress: true,
        macAddress: true,
        nasIdentifier: true,
        voucher: { select: { code: true } },
        router: {
          select: {
            localAddress: true,
            radiusSecretEncrypted: true,
            remotePeer: { select: { wgIp: true } },
          },
        },
      },
    });
    if (sessions.length === 0) return;

    if (!this.enabled) {
      this.logger.log(
        `CoA disabled (RADIUS_COA_ENABLED=false) — skip disconnect ${label} nasCount=${sessions.length}`,
      );
      return;
    }
    // Agrégation par NAS distinct : une alerte groupée en fin d'appel plutôt
    // qu'un warn par session (anti-spam). On ne stocke que des IP — jamais de
    // secret ni de code voucher.
    const attemptedNas = new Set<string>();
    const failedNas = new Set<string>();

    for (const session of sessions) {
      const nasIp = session.router.remotePeer?.wgIp ?? hostOf(session.router.localAddress);
      if (!nasIp) {
        this.logger.warn(`CoA no NAS address for ${label} — skip one session`);
        attemptedNas.add(UNKNOWN_NAS);
        failedNas.add(UNKNOWN_NAS);
        continue;
      }
      attemptedNas.add(nasIp);
      // Chaque NAS a SON propre secret (Router.radiusSecretEncrypted, AES-256-GCM) :
      // radclient doit signer le Disconnect avec le secret de CE routeur, sinon
      // FreeRADIUS rejette le paquet. Pas de secret → on saute cette session.
      if (!session.router.radiusSecretEncrypted) {
        this.logger.warn(`CoA no secret for router ${label} nas=${nasIp} — skip one session`);
        failedNas.add(nasIp);
        continue;
      }
      const secret = this.crypto.decrypt(session.router.radiusSecretEncrypted);
      // Attributs d'identification de session d'un Disconnect-Request RFC 5176 §3.
      // RouterOS hotspot REFUSE un Disconnect qui ne matche pas une session connue
      // (Error-Cause 406 Unsupported-Extension observé avec User-Name seul). Le
      // combo que MikroTik sait matcher : User-Name + Acct-Session-Id (identifiant
      // exact de la session côté NAS). On ajoute Framed-IP-Address et
      // Calling-Station-Id quand on les a (captés à l'accounting) pour maximiser le
      // matching si l'Acct-Session-Id manque (session legacy sans accounting). Un
      // attribut absent n'est jamais envoyé (pas de valeur vide → pas de NAK).
      // Durcissement injection : les valeurs issues du NAS (Acct-Session-Id, IP,
      // MAC) sont interpolées dans `Attr="value"` puis écrites sur le stdin de
      // radclient, où `"` `,` `\` et les sauts de ligne injecteraient des
      // attributs. On ne transmet une valeur que si elle respecte le charset
      // RADIUS attendu (`radiusAttrValue`) ; sinon on l'omet (jamais de valeur
      // vide → pas de NAK), le matching retombant sur les attributs restants.
      // User-Name = code voucher (alphanumérique par génération) : passé par le
      // même garde-fou que les valeurs issues du NAS, par cohérence anti-injection.
      const userName = radiusAttrValue(session.voucher.code);
      const acctSessionId = radiusAttrValue(session.acctSessionId);
      const ipAddress = radiusAttrValue(session.ipAddress);
      const macAddress = radiusAttrValue(session.macAddress);
      const attrs = [
        `User-Name="${userName}"`,
        ...(acctSessionId ? [`Acct-Session-Id="${acctSessionId}"`] : []),
        ...(ipAddress ? [`Framed-IP-Address="${ipAddress}"`] : []),
        ...(macAddress ? [`Calling-Station-Id="${macAddress}"`] : []),
      ].join(',');
      try {
        await this.radclient(nasIp, secret, attrs);
        this.logger.log(`CoA disconnect sent ${label} nas=${nasIp}`);
      } catch (err) {
        // Best-effort : on continue sur les autres NAS.
        this.logger.warn(
          `CoA disconnect failed ${label} nas=${nasIp}: ${(err as Error).message}`,
        );
        failedNas.add(nasIp);
      }
    }

    if (failedNas.size > 0) {
      this.reportFailures(label, attemptedNas, failedNas);
    }
  }

  /**
   * Alerte agrégée (une seule par appel `disconnect*`) sur les NAS en échec, via
   * le canal d'alerting opérationnel existant (AlertService : webhook + cooldown
   * par clé). La clé inclut la liste triée des NAS en échec → même panne répétée
   * = même clé = rate-limitée par le cooldown d'AlertService (pas de martèlement).
   * Best-effort absolu : jamais d'exception propagée au chemin CoA.
   */
  private reportFailures(
    label: string,
    attemptedNas: Set<string>,
    failedNas: Set<string>,
  ): void {
    try {
      const nas = [...failedNas].sort();
      const snapshot: CoaFailureSnapshot = {
        at: new Date().toISOString(),
        label,
        failedNas: failedNas.size,
        totalNas: attemptedNas.size,
        nas,
      };
      this.lastFailure = snapshot;
      this.logger.warn({
        event: 'radius.coa_failures',
        label,
        failedNas: snapshot.failedNas,
        totalNas: snapshot.totalNas,
        nas,
      });
      void this.alerts.emit(
        `radius.coa-failed:${nas.join(',')}`,
        'CoA en échec : routeurs injoignables ou refusés',
        `${snapshot.failedNas}/${snapshot.totalNas} routeur(s) RADIUS injoignables ou ont refusé la déconnexion (${label}). NAS concernés : ${nas.join(', ')}.`,
        { label, failedNas: snapshot.failedNas, totalNas: snapshot.totalNas, nas },
      );
    } catch (err) {
      // Une panne de l'alerting ne doit jamais casser la boucle CoA.
      this.logger.warn(
        `CoA failure alert emission error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private radclient(nasIp: string, secret: string, attrs: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const child = execFile(
        'radclient',
        ['-x', '-t', '2', '-r', '1', `${nasIp}:${COA_PORT}`, 'disconnect', secret],
        { timeout: RADCLIENT_TIMEOUT_MS },
        (err) => (err ? reject(err) : resolve()),
      );
      child.stdin?.end(`${attrs}\n`);
    });
  }
}

/**
 * Valeur d'attribut RADIUS sûre pour le stdin de radclient. Autorise un sous-
 * ensemble strict de caractères imprimables (alphanum + `.:-_/@=` + espace), ce
 * qui couvre les Acct-Session-Id RouterOS (hex), les IP et les MAC. REJETTE tout
 * ce qui permettrait une injection d'attribut : guillemet, virgule, backslash,
 * saut de ligne, caractères de contrôle. Retourne null si la valeur est absente
 * ou non conforme (l'attribut est alors omis du Disconnect-Request).
 */
function radiusAttrValue(value: string | null): string | null {
  if (!value) return null;
  return /^[A-Za-z0-9.:\-_/@= ]+$/.test(value) ? value : null;
}

/** "IP:port" (localAddress LAN) → "IP". */
function hostOf(localAddress: string | null): string | null {
  if (!localAddress) return null;
  const host = localAddress.split(':')[0];
  return host.length > 0 ? host : null;
}

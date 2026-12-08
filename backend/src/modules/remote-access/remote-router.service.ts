import {
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { RemotePeerStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { getTenantContext } from '../../common/context/tenant-context';
import {
  RouterOsApiError,
  RouterOsAuthError,
  type ApiRow,
  type RouterOsApiClient,
  withRouterOsApi,
} from '../../common/routeros/routeros-api.client';

// RouterOS binary API — enabled by default (no `www`/REST service needed).
const ROUTEROS_API_PORT = 8728;
const REQUEST_TIMEOUT_MS = 12_000;
const BATCH_TIMEOUT_MS = 60_000;

/**
 * Drives a router from the backend over the WireGuard tunnel using the RouterOS
 * binary API (8728), the same protocol the mobile app speaks on the LAN. Uses
 * the router credentials stored encrypted at rest (pushed on PRO activation).
 *
 * `run()` is the shared entry point every remote router operation composes on
 * (hotspot config, voucher push, session polling): it enforces the PRO gate,
 * decrypts the credentials, opens an authenticated 8728 session over the tunnel,
 * and always closes it. No arbitrary command passthrough is exposed over HTTP.
 */
@Injectable()
export class RemoteRouterService {
  private readonly logger = new Logger(RemoteRouterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  async run<T>(
    routerId: string,
    fn: (client: RouterOsApiClient) => Promise<T>,
    opts?: { timeoutMs?: number; retries?: number },
  ): Promise<T> {
    const tenantId = getTenantContext()?.tenantId;
    if (!tenantId || !(await this.subscriptions.isRemoteAllowed(tenantId))) {
      throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.SUBSCRIPTION_INACTIVE, 'Abonnement payant actif requis.');
    }

    const router = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { id: true, credEncrypted: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');
    if (!router.credEncrypted) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.ROUTER_CREDS_MISSING, 'Identifiants RouterOS non configurés pour ce routeur');
    }

    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId, status: RemotePeerStatus.ACTIVE },
      select: { wgIp: true },
    });
    if (!peer) throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.TUNNEL_NOT_PROVISIONED, 'Tunnel non provisionné');

    const creds = JSON.parse(this.crypto.decrypt(router.credEncrypted)) as {
      username: string;
      password: string;
    };

    const timeoutMs = opts?.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const maxRetries = opts?.retries ?? 0;

    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const result = await withRouterOsApi(
          {
            host: peer.wgIp,
            port: ROUTEROS_API_PORT,
            username: creds.username,
            password: creds.password,
            timeoutMs,
          },
          fn,
        );
        // L'API a répondu : le routeur est joignable. On efface le compteur
        // d'échecs pour que RouterHealthCron le repasse ONLINE (sortie du DEGRADED).
        // Le filtre `gt: 0` rend l'écriture inutile quand il n'y a rien à effacer
        // ET évite une course : on ne se fie pas au compteur lu avant la boucle.
        await this.clearSyncFailures(routerId);
        return result;
      } catch (e) {
        if (e instanceof RouterOsAuthError) {
          throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.ROUTER_CREDS_INVALID, 'Identifiants RouterOS incorrects');
        }
        if (e instanceof RouterOsApiError) {
          this.logger.warn(`RouterOS refused command on ${routerId}: ${e.message}`);
          throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_COMMAND_REFUSED, 'Le routeur a refusé la commande.');
        }
        lastError = e as Error;
        if (attempt < maxRetries) {
          this.logger.warn(
            `Router ${routerId} unreachable (attempt ${attempt + 1}/${maxRetries + 1}), retrying...`,
          );
          await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        }
      }
    }
    // Tunnel WG up mais API RouterOS muette (timeout) : on incrémente le compteur
    // d'échecs. Au seuil, RouterHealthCron/le reconciler basculent le routeur en
    // DEGRADED, ce qui apaise l'alerte ops-health (ORANGE au lieu de RED) sans
    // cesser de sonder : le cron d'expiration retente (throttlé par son cooldown)
    // et un succès rappellera clearSyncFailures → retour ONLINE.
    await this.recordSyncFailure(routerId);
    throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_UNREACHABLE, `Routeur injoignable via le tunnel${lastError ? `: ${lastError.message}` : ''}`);
  }

  /** Jamais throw : un échec d'écriture du compteur ne doit pas masquer l'erreur routeur. */
  private async recordSyncFailure(routerId: string): Promise<void> {
    try {
      await this.prisma.router.updateMany({
        where: { id: routerId, deletedAt: null },
        data: { syncFailCount: { increment: 1 } },
      });
    } catch {
      /* best-effort */
    }
  }

  private async clearSyncFailures(routerId: string): Promise<void> {
    try {
      await this.prisma.router.updateMany({
        where: { id: routerId, deletedAt: null, syncFailCount: { gt: 0 } },
        data: { syncFailCount: 0 },
      });
    } catch {
      /* best-effort */
    }
  }

  async systemResource(routerId: string): Promise<ApiRow> {
    const rows = await this.run(routerId, (c) =>
      c.command(['/system/resource/print']),
    );
    return rows[0] ?? {};
  }

  async reboot(routerId: string): Promise<void> {
    await this.run(routerId, (c) => c.command(['/system/reboot']));
  }

  async adminSystemResource(tenantId: string, routerId: string): Promise<ApiRow> {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, tenantId, deletedAt: null },
      select: { id: true, credEncrypted: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable');
    if (!router.credEncrypted) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.ROUTER_CREDS_MISSING, 'Identifiants RouterOS non configurés');
    }

    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId, status: RemotePeerStatus.ACTIVE },
      select: { wgIp: true },
    });
    if (!peer) throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.TUNNEL_NOT_PROVISIONED, 'Tunnel non provisionné');

    const creds = JSON.parse(this.crypto.decrypt(router.credEncrypted)) as {
      username: string;
      password: string;
    };

    const rows = await withRouterOsApi(
      { host: peer.wgIp, port: ROUTEROS_API_PORT, username: creds.username, password: creds.password, timeoutMs: REQUEST_TIMEOUT_MS },
      (c) => c.command(['/system/resource/print']),
    );
    return rows[0] ?? {};
  }

  async adminReboot(tenantId: string, routerId: string): Promise<void> {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, tenantId, deletedAt: null },
      select: { id: true, credEncrypted: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable');
    if (!router.credEncrypted) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.ROUTER_CREDS_MISSING, 'Identifiants RouterOS non configurés');
    }

    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId, status: RemotePeerStatus.ACTIVE },
      select: { wgIp: true },
    });
    if (!peer) throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.TUNNEL_NOT_PROVISIONED, 'Tunnel non provisionné');

    const creds = JSON.parse(this.crypto.decrypt(router.credEncrypted)) as {
      username: string;
      password: string;
    };

    try {
      await withRouterOsApi(
        { host: peer.wgIp, port: ROUTEROS_API_PORT, username: creds.username, password: creds.password, timeoutMs: REQUEST_TIMEOUT_MS },
        (c) => c.command(['/system/reboot']),
      );
    } catch (err) {
      this.logger.error({
        errorCode: 'ROUTER_REBOOT_FAILED',
        routerId,
        tenantId,
        error: err instanceof Error ? err.message : String(err),
      });
      if (err instanceof RouterOsAuthError) {
        throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_CREDS_INVALID, 'Authentification RouterOS échouée. Vérifiez les identifiants.', { routerId });
      }
      throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_UNREACHABLE, 'Routeur injoignable. Vérifiez la connexion WireGuard.', { routerId });
    }
  }
}

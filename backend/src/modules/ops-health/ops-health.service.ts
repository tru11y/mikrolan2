import { Injectable } from '@nestjs/common';
import { ManagementMode, Prisma, RouterHealth } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RouterRow, RoutersHealth, summarizeRouters } from './router-health.logic';

export type HealthLevel = 'GREEN' | 'ORANGE' | 'RED';

export interface RouterApiHealth {
  /** ORANGE si au moins un routeur a l'API injoignable, sinon GREEN. Jamais RED. */
  level: HealthLevel;
  /** Routeurs REMOTE DEGRADED : tunnel WG actif mais API RouterOS muette (timeouts). */
  degraded: number;
  /** Échantillon (max 20) trié par nombre d'échecs décroissant, pour le message d'alerte. */
  routers: Array<{ id: string; name: string; syncFailCount: number }>;
}

export interface ExpiryHealth {
  level: HealthLevel;
  /** Tickets expirés que le cron peut traiter (routeur joignable). */
  pendingOnline: number;
  /** Expirés sur routeur hors ligne / sans identifiants / supprimé : le cron les saute volontairement. */
  pendingOffline: number;
  oldestPendingMinutes: number | null;
  appliedLast24h: number;
  lastExpiredAt: Date | null;
}

/** Le cron d'expiration tourne toutes les 5 min : au-delà, il est considéré bloqué. */
export const PENDING_RED_AFTER_MINUTES = 30;

export function expiryLevel(pendingOnline: number, oldestMinutes: number | null): HealthLevel {
  if (pendingOnline === 0) return 'GREEN';
  return (oldestMinutes ?? 0) >= PENDING_RED_AFTER_MINUTES ? 'RED' : 'ORANGE';
}

@Injectable()
export class OpsHealthService {
  constructor(private readonly prisma: PrismaService) {}

  async getExpiryHealth(now: Date = new Date()): Promise<ExpiryHealth> {
    const since = new Date(now.getTime() - 24 * 3_600_000);
    // `blocked` = ticket que le cron ne peut pas appliquer utilement : routeur
    // supprimé, sans identifiants, hors ligne, OU DEGRADED (API RouterOS muette
    // malgré le tunnel WG). Divergence VOLONTAIRE avec VoucherExpiryCron.run, qui
    // retente les DEGRADED comme sonde de récupération : ici on les classe bloqués
    // pour que l'alerte reste ORANGE (pendingOffline) au lieu de RED en boucle.
    const [pendingRow, applied, last] = await Promise.all([
      this.prisma.$queryRaw<Array<{ pending: bigint; blocked: bigint; oldest: Date | null }>>`
        SELECT COUNT(*) FILTER (WHERE NOT x.blocked) AS pending,
               COUNT(*) FILTER (WHERE x.blocked) AS blocked,
               MIN(x.due) FILTER (WHERE NOT x.blocked) AS oldest
        FROM (
          SELECT v."usedAt" + p."durationMinutes" * interval '1 minute' AS due,
                 (r."deletedAt" IS NOT NULL
                  OR (r.mode = 'REMOTE' AND (r."credEncrypted" IS NULL OR r.health IN ('OFFLINE', 'DEGRADED')))) AS blocked
          FROM "Voucher" v
          JOIN "Plan" p ON p.id = v."planId"
          JOIN "Router" r ON r.id = v."routerId"
          WHERE v.status = 'ACTIVE' AND v."expiresAt" IS NULL AND v."usedAt" IS NOT NULL
            AND v."usedAt" + p."durationMinutes" * interval '1 minute' <= ${now}
        ) x`,
      this.prisma.voucher.count({ where: { expiresAt: { gte: since, lte: now } } }),
      this.prisma.voucher.aggregate({
        _max: { expiresAt: true },
        where: { expiresAt: { lte: now } },
      }),
    ]);
    const pendingOnline = Number(pendingRow[0]?.pending ?? 0n);
    const pendingOffline = Number(pendingRow[0]?.blocked ?? 0n);
    const oldest = pendingRow[0]?.oldest ?? null;
    const oldestPendingMinutes = oldest
      ? Math.floor((now.getTime() - oldest.getTime()) / 60_000)
      : null;
    return {
      level: expiryLevel(pendingOnline, oldestPendingMinutes),
      pendingOnline,
      pendingOffline,
      oldestPendingMinutes,
      appliedLast24h: applied,
      lastExpiredAt: last._max.expiresAt,
    };
  }

  /**
   * Routeurs dont l'API RouterOS est injoignable alors que le tunnel WG est actif
   * (état DEGRADED, posé sur `syncFailCount >= seuil`). Alerte ORANGE dédiée : le
   * cron d'expiration suppose à tort ces routeurs joignables (RED désactivé côté
   * expiry), il faut donc un signal propre « API injoignable » côté opérateur.
   * Aucun secret lu.
   */
  async getRouterApiHealth(): Promise<RouterApiHealth> {
    const where = { mode: ManagementMode.REMOTE, deletedAt: null, health: RouterHealth.DEGRADED };
    const [degraded, rows] = await Promise.all([
      this.prisma.router.count({ where }),
      this.prisma.router.findMany({
        where,
        select: { id: true, alias: true, identity: true, syncFailCount: true },
        orderBy: { syncFailCount: 'desc' },
        take: 20,
      }),
    ]);
    return {
      level: degraded > 0 ? 'ORANGE' : 'GREEN',
      degraded,
      routers: rows.map((r) => ({ id: r.id, name: r.alias ?? r.identity, syncFailCount: r.syncFailCount })),
    };
  }

  /** Une seule requête bornée aux routeurs non supprimés ; aucun secret n'est lu. */
  /** `tenantIds` restreint le périmètre (tests isolés) ; l'endpoint SUPER_ADMIN ne le passe pas. */
  async getRoutersHealth(now: Date = new Date(), tenantIds?: string[]): Promise<RoutersHealth> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        mode: RouterRow['mode'];
        health: RouterRow['health'];
        has_cred: boolean;
        last_heartbeat: Date | null;
        created_at: Date;
      }>
    >`SELECT r.id, COALESCE(r.alias, r.identity) AS name, r.mode::text AS mode, r.health::text AS health,
             (r."credEncrypted" IS NOT NULL) AS has_cred, r."lastHeartbeat" AS last_heartbeat,
             r."createdAt" AS created_at
      FROM "Router" r WHERE r."deletedAt" IS NULL
      ${tenantIds ? Prisma.sql`AND r."tenantId" = ANY(${tenantIds})` : Prisma.empty}`;
    return summarizeRouters(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        mode: r.mode,
        health: r.health,
        credentialsConfigured: r.has_cred,
        lastHeartbeat: r.last_heartbeat,
        createdAt: r.created_at,
      })),
      now,
    );
  }
}

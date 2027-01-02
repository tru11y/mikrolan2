import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  AuditAction,
  ManagementMode,
  Prisma,
  RouterHealth,
  SessionStatus,
  UserRole,
  VoucherStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import { EventLogService } from '../events/event-log.service';
import { cutHotspotUser } from '../../common/routeros/hotspot.ops';
import { expiryCutMode } from '../../common/routeros/expiry-cut-mode';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { setTenantContext, tenantStore } from '../../common/context/tenant-context';
import { computeExpiresAt } from './voucher.service';

const BATCH_SIZE = 200;
// Après un échec routeur, on ne le retente pas avant ce délai : un routeur hors ligne
// ne doit ni ralentir les autres (timeouts en série) ni monopoliser le lot.
const ROUTER_COOLDOWN_MS = 15 * 60_000;
// Au-delà, c'est le routeur qui refuse d'écrire (compte en lecture seule), pas un ticket.
const MAX_REFUSALS_PER_ROUTER = 3;

/**
 * Applique l'expiration côté routeur. RouterOS n'impose que `limit-uptime`
 * (temps connecté cumulé) : sans ce job, un ticket entamé mais inactif reste
 * utilisable bien après `usedAt + durée`. Le statut reste ACTIVE (revenu et
 * protections de suppression inchangés) ; `expiresAt` persiste la décision.
 */
@Injectable()
export class VoucherExpiryCron {
  private readonly logger = new Logger(VoucherExpiryCron.name);
  private running = false;
  private readonly cooldowns = new Map<string, number>();
  // Tickets mis en attente un à un (commande refusée, ou un de leurs routeurs en pause) :
  // sans cela ils reviendraient chaque minute et monopoliseraient le lot.
  private readonly held = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly remote: RemoteRouterService,
    private readonly eventLog: EventLogService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async enforceExpiry(): Promise<number> {
    if (this.running || expiryCutMode() === 'off') return 0;
    this.running = true;
    try {
      return await this.run(new Date());
    } finally {
      this.running = false;
    }
  }

  async run(now: Date): Promise<number> {
    const mode = expiryCutMode();
    if (mode === 'off') return 0;
    for (const map of [this.cooldowns, this.held]) {
      for (const [key, until] of map) {
        if (until <= now.getTime()) map.delete(key);
      }
    }
    // LOCAL : base seule, toujours traité. REMOTE : seulement si des identifiants existent
    // et que le routeur n'est pas déclaré hors ligne (sinon timeout garanti).
    const reachable: Prisma.RouterWhereInput = {
      deletedAt: null,
      OR: [
        { mode: ManagementMode.LOCAL },
        // On NE sort PAS les DEGRADED : ce cron reste la sonde de récupération
        // (throttlé par le cooldown 15 min). Les exclure les figerait DEGRADED à
        // vie si l'API revient sans qu'aucun autre appel `run()` ne les reteste.
        { mode: ManagementMode.REMOTE, credEncrypted: { not: null }, health: { not: RouterHealth.OFFLINE } },
      ],
    };
    // L'échéance (usedAt + durée du forfait) ne s'exprime pas en SQL via Prisma : on la
    // ramène à un seuil `usedAt <= now - durée` par durée distincte de forfait. Sans cela,
    // `take` s'applique à des tickets pas encore expirés et les expirés plus récents
    // restent bloqués derrière eux (starvation).
    const durations = await this.prisma.plan.findMany({
      distinct: ['durationMinutes'],
      select: { durationMinutes: true },
    });
    const expiredNow: Prisma.VoucherWhereInput[] = durations.map(({ durationMinutes }) => ({
      plan: { durationMinutes },
      usedAt: { lte: new Date(now.getTime() - durationMinutes * 60_000) },
    }));
    if (expiredNow.length === 0) return 0;
    const candidates = await this.prisma.voucher.findMany({
      where: {
        status: VoucherStatus.ACTIVE,
        expiresAt: null,
        usedAt: { not: null },
        OR: expiredNow,
        routerId: { notIn: [...this.cooldowns.keys()] },
        id: { notIn: [...this.held.keys()] },
        router: reachable,
      },
      orderBy: { usedAt: 'asc' },
      take: BATCH_SIZE,
      select: {
        id: true,
        code: true,
        tenantId: true,
        routerId: true,
        mikrotikId: true,
        usedAt: true,
        plan: { select: { durationMinutes: true } },
        router: { select: { mode: true } },
        sessions: {
          select: {
            routerId: true,
            status: true,
            router: { select: { mode: true, deletedAt: true, credEncrypted: true, health: true } },
          },
        },
      },
    });

    if (mode === 'dry') return this.report(candidates, now);

    let enforced = 0;
    const failedRouters = new Set<string>();
    const refusals = new Map<string, number>();
    for (const v of candidates) {
      // Un ticket en échec ne doit jamais interrompre les suivants.
      try {
        const expiresAt = computeExpiresAt(v.usedAt, v.plan.durationMinutes);
        if (!expiresAt || expiresAt.getTime() > now.getTime()) continue;
        if (v.router.mode === ManagementMode.REMOTE) {
          // Un ticket RADIUS peut être connecté sur un autre routeur que le sien.
          // Un routeur de roaming non pilotable bloquerait l'échéance : la synchro l'y recoupera.
          const roaming = v.sessions.filter(
            (s) =>
              s.status === SessionStatus.ACTIVE &&
              s.router.mode === ManagementMode.REMOTE &&
              !s.router.deletedAt &&
              Boolean(s.router.credEncrypted) &&
              s.router.health !== RouterHealth.OFFLINE,
          );
          // Le routeur d'origine ne compte que s'il porte l'utilisateur ou une session.
          const onOrigin =
            Boolean(v.mikrotikId) ||
            v.sessions.some((s) => s.routerId === v.routerId && s.status === SessionStatus.ACTIVE);
          const targets = new Set([...(onOrigin ? [v.routerId] : []), ...roaming.map((s) => s.routerId)]);
          // Chaque routeur joignable est coupé ; l'échéance n'est actée que si tous l'ont été.
          let complete = true;
          for (const routerId of targets) {
            if (failedRouters.has(routerId) || this.cooldowns.has(routerId)) {
              complete = false;
              continue;
            }
            try {
              await this.cutOnRouter(v.tenantId, routerId, v.code, routerId === v.routerId ? v.mikrotikId : null);
              this.cooldowns.delete(routerId);
              refusals.delete(routerId);
            } catch (err) {
              complete = false;
              if (err instanceof BusinessException && err.errorCode === ErrorCode.ROUTER_COMMAND_REFUSED) {
                this.held.set(v.id, now.getTime() + ROUTER_COOLDOWN_MS);
                const count = (refusals.get(routerId) ?? 0) + 1;
                refusals.set(routerId, count);
                if (count >= MAX_REFUSALS_PER_ROUTER) {
                  failedRouters.add(routerId);
                  this.cooldowns.set(routerId, now.getTime() + ROUTER_COOLDOWN_MS);
                }
              } else {
                failedRouters.add(routerId);
                // Une base saturée n'est pas une panne du routeur : retenté au passage suivant.
                if (!(err instanceof Error && err.name.startsWith('PrismaClient'))) {
                  this.cooldowns.set(routerId, now.getTime() + ROUTER_COOLDOWN_MS);
                }
              }
              this.logger.warn({
                errorCode: 'VOUCHER_EXPIRY_ROUTER_FAILED',
                voucherId: v.id,
                routerId,
                cooldownMinutes: ROUTER_COOLDOWN_MS / 60_000,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }
          if (!complete) {
            const until = Math.max(0, ...[...targets].map((id) => this.cooldowns.get(id) ?? 0));
            if (until) this.held.set(v.id, until);
            continue;
          }
        }
        await this.prisma.voucher.updateMany({
          where: { id: v.id, status: VoucherStatus.ACTIVE, expiresAt: null },
          data: { expiresAt },
        });
        await this.prisma.session.updateMany({
          where: { voucherId: v.id, status: SessionStatus.ACTIVE },
          data: { status: SessionStatus.TERMINATED, terminatedAt: now },
        });
        await this.eventLog.success(AuditAction.UPDATE, 'Voucher', v.id, {
          routerId: v.routerId,
          action: 'EXPIRY_ENFORCED',
          viaRouter: v.router.mode === ManagementMode.REMOTE,
        }, { tenantId: v.tenantId });
        enforced += 1;
      } catch (err) {
        this.logger.warn({
          errorCode: 'VOUCHER_EXPIRY_ENFORCE_FAILED',
          voucherId: v.id,
          routerId: v.routerId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (enforced > 0) this.logger.log(`Expiry enforced on ${enforced} vouchers`);
    return enforced;
  }

  /** Mode `dry` : dit ce qui serait coupé, sans routeur ni écriture en base. */
  private report(candidates: Array<{ id: string; routerId: string }>, now: Date): number {
    if (candidates.length) {
      this.logger.log({
        message: 'VOUCHER_EXPIRY_DRY_RUN',
        at: now.toISOString(),
        count: candidates.length,
        sample: candidates.slice(0, 20).map(({ id, routerId }) => ({ voucherId: id, routerId })),
      });
    }
    return 0;
  }

  private cutOnRouter(
    tenantId: string,
    routerId: string,
    code: string,
    mikrotikId: string | null,
  ): Promise<void> {
    return tenantStore.run({}, async () => {
      setTenantContext({ tenantId, userId: 'system-voucher-expiry', role: UserRole.OWNER });
      await this.remote.run(routerId, (client) => cutHotspotUser(client, code, mikrotikId));
    });
  }
}

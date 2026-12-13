import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { ManagementMode, RouterHealth } from '@prisma/client';

// Aligné sur HANDSHAKE_FRESH_S du réconciliateur WireGuard : au-delà, le peer
// n'a pas handshaké récemment → OFFLINE. Un seuil plus large (ancien : 5 min)
// faisait osciller la santé entre ce cron et le réconciliateur (flapping +
// notifications « de nouveau en ligne » en boucle).
const OFFLINE_THRESHOLD_MS = 150 * 1000;
export const DEGRADED_THRESHOLD = 3; // 3+ sync failures = DEGRADED

/**
 * Backstop de cohérence pour la santé des routeurs REMOTE à partir de
 * `lastHeartbeat` (écrit par le réconciliateur WireGuard). Ce cron ne gère QUE
 * les routeurs REMOTE : un routeur LOCAL n'a pas de peer WireGuard, donc jamais
 * de heartbeat — le marquer OFFLINE était un faux positif systématique (+ push
 * « hors ligne » pour toute la flotte gratuite).
 *
 * Il n'émet AUCUNE notification : le réconciliateur WireGuard est l'émetteur
 * unique des transitions ONLINE/OFFLINE REMOTE (évite les doublons). Ce cron ne
 * fait qu'aligner silencieusement `health` si le réconciliateur a pris du retard.
 */
@Injectable()
export class RouterHealthCron {
  private readonly logger = new Logger(RouterHealthCron.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async checkRouterHealth(): Promise<void> {
    const now = new Date();
    const threshold = new Date(now.getTime() - OFFLINE_THRESHOLD_MS);

    const routers = await this.prisma.router.findMany({
      where: { deletedAt: null, mode: ManagementMode.REMOTE },
      select: {
        id: true,
        identity: true,
        health: true,
        lastHeartbeat: true,
        syncFailCount: true,
      },
    });

    for (const router of routers) {
      let newHealth: RouterHealth;
      if (!router.lastHeartbeat || router.lastHeartbeat < threshold) {
        newHealth = RouterHealth.OFFLINE;
      } else if (router.syncFailCount >= DEGRADED_THRESHOLD) {
        newHealth = RouterHealth.DEGRADED;
      } else {
        newHealth = RouterHealth.ONLINE;
      }

      if (newHealth === router.health) continue;

      await this.prisma.router.update({
        where: { id: router.id },
        data: { health: newHealth },
      });
      this.logger.debug(`Router ${router.identity} health → ${newHealth} (backstop)`);
    }
  }
}

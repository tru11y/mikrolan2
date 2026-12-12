import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { TicketOrderStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MAX_FULFILL_ATTEMPTS, TicketFulfillmentService } from './ticket-fulfillment.service';

const BATCH_SIZE = 50;
// Laisse le temps au webhook d'arriver avant d'interroger le prestataire.
const FIRST_CHECK_DELAY_MS = 45_000;
// Un paiement validé à la dernière seconde doit encore être vu avant l'expiration.
const EXPIRY_GRACE_MS = 5 * 60_000;
// Prestataire injoignable ou clés révoquées : la commande finit quand même par expirer.
const HARD_EXPIRY_MS = 24 * 60 * 60_000;
// Après un échec d'interrogation, le tenant est mis de côté pour ne pas bloquer les autres.
const TENANT_COOLDOWN_MS = 5 * 60_000;
// La commande fautive attend plus longtemps que son tenant : sans cela elle repasserait
// en tête à chaque reprise et priverait de suivi les autres commandes du même compte.
const ORDER_COOLDOWN_MS = 30 * 60_000;

/**
 * Filet de sécurité du webhook : Jèko ne notifie pas les échecs et peut
 * désactiver un webhook, donc chaque commande en attente est interrogée ici.
 */
@Injectable()
export class TicketOrderCron {
  private readonly logger = new Logger(TicketOrderCron.name);
  private running = false;
  private readonly cooldowns = new Map<string, number>();
  private readonly orderCooldowns = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly fulfillment: TicketFulfillmentService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.run(new Date());
    } finally {
      this.running = false;
    }
  }

  async run(now: Date): Promise<void> {
    await this.pollPending(now);
    await this.expire(now);
    await this.retryFulfillment(now);
  }

  private async pollPending(now: Date): Promise<void> {
    for (const [tenantId, until] of this.cooldowns) {
      if (until <= now.getTime()) this.cooldowns.delete(tenantId);
    }
    for (const [orderId, until] of this.orderCooldowns) {
      if (until <= now.getTime()) this.orderCooldowns.delete(orderId);
    }
    const pending = await this.prisma.ticketOrder.findMany({
      where: {
        status: TicketOrderStatus.PENDING,
        id: { notIn: [...this.orderCooldowns.keys()] },
        tenantId: { notIn: [...this.cooldowns.keys()] },
        providerPaymentId: { not: null },
        createdAt: { lte: new Date(now.getTime() - FIRST_CHECK_DELAY_MS) },
      },
      // Les moins récemment interrogées d'abord (jamais interrogées en tête).
      orderBy: [{ lastCheckedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
      take: BATCH_SIZE,
      select: { id: true, tenantId: true, amountXof: true, providerPaymentId: true },
    });
    for (const order of pending) {
      if (this.cooldowns.has(order.tenantId)) continue;
      try {
        await this.fulfillment.checkPayment(order);
      } catch (err) {
        this.cooldowns.set(order.tenantId, now.getTime() + TENANT_COOLDOWN_MS);
        this.orderCooldowns.set(order.id, now.getTime() + ORDER_COOLDOWN_MS);
        this.logger.warn({
          errorCode: 'TICKET_ORDER_POLL_FAILED',
          orderId: order.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * N'expire qu'une commande dont le prestataire a confirmé, après l'échéance,
   * qu'elle n'est pas payée. Un paiement validé plus tard la rouvre (webhook).
   */
  private async expire(now: Date): Promise<void> {
    await this.prisma.ticketOrder.updateMany({
      where: {
        status: TicketOrderStatus.PENDING,
        expiresAt: { lte: new Date(now.getTime() - EXPIRY_GRACE_MS) },
        OR: [
          { providerPaymentId: null },
          { lastCheckedAt: { gte: this.prisma.ticketOrder.fields.expiresAt } },
          { expiresAt: { lte: new Date(now.getTime() - HARD_EXPIRY_MS) } },
        ],
      },
      data: { status: TicketOrderStatus.EXPIRED },
    });
  }

  private async retryFulfillment(now: Date): Promise<void> {
    const paid = await this.prisma.ticketOrder.findMany({
      where: {
        status: TicketOrderStatus.PAID,
        fulfillAttempts: { lt: MAX_FULFILL_ATTEMPTS },
        OR: [{ nextFulfillAt: null }, { nextFulfillAt: { lte: now } }],
      },
      orderBy: { paidAt: 'asc' },
      take: BATCH_SIZE,
      select: { id: true },
    });
    for (const { id } of paid) {
      await this.fulfillment.fulfill(id);
    }
  }
}

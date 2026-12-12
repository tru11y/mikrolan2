import { Injectable, Logger } from '@nestjs/common';
import { GenerationType, TicketOrderStatus, UserRole } from '@prisma/client';
import { setTenantContext, tenantStore } from '../../common/context/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { VoucherService } from '../vouchers/voucher.service';
import { JekoClient } from './jeko.client';
import { MerchantAccountService } from './merchant-account.service';

/** Au-delà, la commande reste PAID et se règle à la main (ticket remis ou remboursement). */
export const MAX_FULFILL_ATTEMPTS = 12;
const MAX_BACKOFF_MINUTES = 30;

interface PayableOrder {
  id: string;
  tenantId: string;
  amountXof: number;
  providerPaymentId: string | null;
}

/**
 * Passe une commande de PENDING à PAID puis à FULFILLED. Chaque transition est
 * un `updateMany` conditionnel : webhook, cron et relances peuvent se croiser,
 * une seule exécution gagne.
 */
@Injectable()
export class TicketFulfillmentService {
  private readonly logger = new Logger(TicketFulfillmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly merchants: MerchantAccountService,
    private readonly jeko: JekoClient,
    private readonly vouchers: VoucherService,
  ) {}

  /** Webhook : la notification ne fait foi de rien, elle déclenche une vérification. */
  async checkPaymentByReference(
    tenantId: string,
    orderId: string,
    notifiedPaymentId?: string,
  ): Promise<void> {
    const order = await this.prisma.ticketOrder.findFirst({
      where: { id: orderId, tenantId },
      select: { id: true, tenantId: true, amountXof: true, providerPaymentId: true },
    });
    if (order) await this.checkPayment(order, notifiedPaymentId);
  }

  /**
   * Interroge le prestataire avec les clés du tenant : c'est sa réponse, et elle
   * seule, qui fait passer la commande à PAID.
   */
  async checkPayment(order: PayableOrder, notifiedPaymentId?: string): Promise<void> {
    // Création du paiement restée sans réponse (délai dépassé) : la commande n'a
    // pas d'identifiant, mais le paiement a pu aboutir. Celui que porte la
    // notification sert alors de piste, jamais de preuve : seul un succès lu chez
    // le prestataire, avec notre référence et notre montant, est retenu.
    const adopting = !order.providerPaymentId;
    const paymentId = order.providerPaymentId ?? notifiedPaymentId;
    if (!paymentId) {
      this.logger.error({ errorCode: 'TICKET_ORDER_NO_PAYMENT_ID', orderId: order.id });
      return;
    }
    const merchant = await this.merchants.loadCredentials(order.tenantId);
    const payment = await this.jeko.getPaymentRequest(merchant.credentials, paymentId);
    const now = new Date();

    if (payment.status === 'success') {
      if (payment.amountCents !== order.amountXof * 100 || payment.reference !== order.id) {
        this.logger.error({
          errorCode: 'TICKET_ORDER_AMOUNT_MISMATCH',
          orderId: order.id,
          expectedCents: order.amountXof * 100,
          paidCents: payment.amountCents,
        });
        // Horodatée pour suivre le cycle normal (expiration) au lieu de bloquer la file.
        await this.prisma.ticketOrder.updateMany({
          where: { id: order.id, status: TicketOrderStatus.PENDING },
          data: { lastCheckedAt: now },
        });
        return;
      }
      // EXPIRED et FAILED inclus : un paiement validé après l'échéance, ou après un
      // premier essai refusé, reste dû à l'acheteur.
      const { count } = await this.prisma.ticketOrder.updateMany({
        where: {
          id: order.id,
          status: {
            in: [TicketOrderStatus.PENDING, TicketOrderStatus.EXPIRED, TicketOrderStatus.FAILED],
          },
        },
        data: {
          status: TicketOrderStatus.PAID,
          paidAt: now,
          lastCheckedAt: now,
          providerPaymentId: paymentId,
        },
      });
      if (count > 0) await this.fulfill(order.id);
      return;
    }
    // Un identifiant non confirmé par un succès ne décide de rien.
    if (adopting) return;

    await this.prisma.ticketOrder.updateMany({
      where: { id: order.id, status: TicketOrderStatus.PENDING },
      data:
        payment.status === 'error'
          ? { status: TicketOrderStatus.FAILED, lastCheckedAt: now }
          : { lastCheckedAt: now },
    });
  }

  /** Crée le ticket d'une commande payée. Renvoie true si elle est livrée. */
  async fulfill(orderId: string): Promise<boolean> {
    const order = await this.prisma.ticketOrder.findUnique({
      where: { id: orderId },
      select: { id: true, tenantId: true, routerId: true, planId: true, fulfillAttempts: true },
    });
    if (!order || order.fulfillAttempts >= MAX_FULFILL_ATTEMPTS) return false;

    const now = new Date();
    const backoffMinutes = Math.min(MAX_BACKOFF_MINUTES, 2 ** order.fulfillAttempts);
    // Réservation : tant que `nextFulfillAt` est dans le futur, personne d'autre ne livre.
    const claim = await this.prisma.ticketOrder.updateMany({
      where: {
        id: order.id,
        status: TicketOrderStatus.PAID,
        fulfillAttempts: order.fulfillAttempts,
        OR: [{ nextFulfillAt: null }, { nextFulfillAt: { lte: now } }],
      },
      data: { nextFulfillAt: new Date(now.getTime() + backoffMinutes * 60_000) },
    });
    if (claim.count === 0) return false;

    let voucherId: string | null = null;
    let retryable = true;
    try {
      const result = await tenantStore.run({}, async () => {
        setTenantContext({
          tenantId: order.tenantId,
          userId: 'system-ticket-sales',
          role: UserRole.OWNER,
        });
        // Clé propre à l'essai : rejouer le même essai rend son ticket, un nouvel
        // essai après échec en crée un autre.
        const generated = await this.vouchers.generate(
          order.routerId,
          { planId: order.planId, quantity: 1 },
          `ticket-order:${order.id}:${order.fulfillAttempts}`,
          GenerationType.AUTO,
        );
        // Essai raté : on retire son ticket mort pour ne pas encombrer le stock du tenant.
        const inProgress = '__replay' in generated && generated.__replay === 'in_progress';
        if (!inProgress && !generated.vouchers?.some((v) => v.provisioned)) {
          await this.vouchers.removeBatch(generated.batchId).catch(() => undefined);
        }
        return generated;
      });
      // Génération encore en cours côté routeur : on repassera sans compter d'échec.
      if ('__replay' in result && result.__replay === 'in_progress') return false;
      const voucher = result.vouchers.find((v) => v.provisioned);
      voucherId = voucher?.id ?? null;
      // Routeur sans accès distant ni RADIUS : le serveur ne pourra jamais livrer.
      if (!voucherId && result.pushedByServer === false) retryable = false;
    } catch (err) {
      this.logger.warn({
        errorCode: 'TICKET_ORDER_FULFILL_FAILED',
        orderId: order.id,
        attempt: order.fulfillAttempts,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if (!voucherId) {
      await this.prisma.ticketOrder.updateMany({
        where: { id: order.id, status: TicketOrderStatus.PAID },
        data: { fulfillAttempts: retryable ? { increment: 1 } : MAX_FULFILL_ATTEMPTS },
      });
      return false;
    }

    await this.prisma.ticketOrder.updateMany({
      where: { id: order.id, status: TicketOrderStatus.PAID },
      data: { status: TicketOrderStatus.FULFILLED, voucherId, fulfilledAt: new Date() },
    });
    return true;
  }
}

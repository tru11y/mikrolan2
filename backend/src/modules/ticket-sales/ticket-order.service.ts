import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ManagementMode,
  PlanStatus,
  Prisma,
  RemotePeerStatus,
  RouterLinkAuthMode,
  RouterLinkStatus,
  TicketOrderStatus,
} from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import type { AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type { CreateTicketOrderDto } from './dto/ticket-order.dto';
import { JEKO_PAYMENT_METHODS, JekoClient, type JekoPaymentMethod } from './jeko.client';
import { MerchantAccountService } from './merchant-account.service';

/** Aligné sur l'expiration d'une demande de paiement directe chez Jèko. */
const ORDER_TTL_MS = 30 * 60_000;

// Le portail est ouvert à tous : sans plafond, un script ferait envoyer par le
// compte de l'opérateur des demandes de paiement à des numéros qui n'ont rien demandé.
const RATE_WINDOW_MS = 10 * 60_000;
const MAX_ORDERS_PER_PHONE = 3;
const MAX_OPEN_ORDERS_PER_PORTAL = 30;

export interface PortalView {
  tenantName: string;
  routerName: string;
  paymentMethods: readonly JekoPaymentMethod[];
  plans: {
    id: string;
    name: string;
    priceXof: number;
    durationMinutes: number;
    dataLimitMb: number | null;
  }[];
}

export interface TicketOrderView {
  orderToken: string;
  status: TicketOrderStatus;
  tenantName: string;
  /** Pour proposer un nouvel achat ; absent si le portail a été fermé entre-temps. */
  portalToken: string | null;
  planName: string;
  amountXof: number;
  /** Où envoyer l'acheteur pour payer ; absent une fois la commande sortie de PENDING. */
  paymentUrl: string | null;
  expiresAt: Date;
  /** Identifiants hotspot, présents une fois le ticket livré. */
  ticket: { code: string; password: string } | null;
}

const ORDER_VIEW_SELECT = {
  tenantId: true,
  voucherId: true,
  publicToken: true,
  status: true,
  amountXof: true,
  paymentUrl: true,
  expiresAt: true,
  planId: true,
  paymentMethod: true,
  plan: { select: { name: true } },
  tenant: { select: { name: true } },
  router: { select: { portalToken: true } },
} satisfies Prisma.TicketOrderSelect;

type OrderRow = Prisma.TicketOrderGetPayload<{ select: typeof ORDER_VIEW_SELECT }>;

function toView(
  row: OrderRow,
  ticket: TicketOrderView['ticket'] = null,
): TicketOrderView {
  return {
    orderToken: row.publicToken,
    status: row.status,
    tenantName: row.tenant.name,
    portalToken: row.router.portalToken,
    planName: row.plan.name,
    amountXof: row.amountXof,
    paymentUrl: row.status === TicketOrderStatus.PENDING ? row.paymentUrl : null,
    expiresAt: row.expiresAt,
    ticket,
  };
}

function portalNotFound(): BusinessException {
  return new BusinessException(
    HttpStatus.NOT_FOUND,
    ErrorCode.PORTAL_NOT_FOUND,
    'Portail introuvable.',
  );
}

function portalUnavailable(): BusinessException {
  return new BusinessException(
    HttpStatus.SERVICE_UNAVAILABLE,
    ErrorCode.PORTAL_UNAVAILABLE,
    "Le paiement en ligne n'est pas disponible pour le moment.",
  );
}

/**
 * Parcours d'achat public. Aucune requête n'a de contexte tenant ici : le
 * tenant se déduit du jeton de portail, puis chaque lecture est bornée
 * explicitement à ce tenant et à ce routeur.
 */
@Injectable()
export class TicketOrderService {
  private readonly logger = new Logger(TicketOrderService.name);
  /** Horodatages des demandes récentes par numéro payeur (mémoire du processus). */
  private readonly phoneHits = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly subscriptions: SubscriptionsService,
    private readonly merchants: MerchantAccountService,
    private readonly jeko: JekoClient,
  ) {}

  async getPortal(portalToken: string): Promise<PortalView> {
    const router = await this.resolvePortal(portalToken);
    const plans = await this.prisma.plan.findMany({
      where: {
        tenantId: router.tenantId,
        routerId: router.id,
        status: PlanStatus.ACTIVE,
        publicSaleEnabled: true,
        deletedAt: null,
      },
      select: { id: true, name: true, priceXof: true, durationMinutes: true, dataLimitMb: true },
      orderBy: [{ displayOrder: 'asc' }, { priceXof: 'asc' }],
    });
    return {
      tenantName: router.tenant.name,
      routerName: router.alias ?? router.identity,
      paymentMethods: JEKO_PAYMENT_METHODS,
      plans,
    };
  }

  async createOrder(
    portalToken: string,
    dto: CreateTicketOrderDto,
    idempotencyKey: string,
  ): Promise<TicketOrderView> {
    const router = await this.resolvePortal(portalToken);

    const replay = await this.findByIdempotencyKey(router.id, idempotencyKey);
    if (replay) return this.replayOrThrow(replay, dto);

    const portalBaseUrl: string = this.config.get('PORTAL_BASE_URL', { infer: true });
    const entitlement = await this.subscriptions.getEntitlement(router.tenantId);
    if (!portalBaseUrl || !entitlement.onlineTicketSales) throw portalUnavailable();

    const plan = await this.prisma.plan.findFirst({
      where: {
        id: dto.planId,
        tenantId: router.tenantId,
        routerId: router.id,
        status: PlanStatus.ACTIVE,
        publicSaleEnabled: true,
        deletedAt: null,
      },
      select: { id: true, priceXof: true },
    });
    if (!plan || plan.priceXof <= 0) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.PLAN_NOT_FOUND,
        'Forfait indisponible.',
      );
    }

    const merchant = await this.merchants.loadCredentials(router.tenantId).catch(() => {
      throw portalUnavailable();
    });
    // Ne jamais encaisser un ticket que le serveur ne saura pas créer sur le routeur.
    if (!(await this.canDeliver(router.id, router.mode))) throw portalUnavailable();
    await this.assertWithinLimits(router.id, dto.payerPhone);

    const id = randomUUID();
    const publicToken = randomBytes(32).toString('base64url');
    try {
      await this.prisma.ticketOrder.create({
        data: {
          id,
          tenantId: router.tenantId,
          routerId: router.id,
          planId: plan.id,
          amountXof: plan.priceXof,
          paymentMethod: dto.paymentMethod,
          publicToken,
          idempotencyKey,
          expiresAt: new Date(Date.now() + ORDER_TTL_MS),
        },
      });
    } catch (err) {
      // Deux requêtes simultanées avec la même clé : la seconde rend la commande de la première.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await this.findByIdempotencyKey(router.id, idempotencyKey);
        if (winner) return this.replayOrThrow(winner, dto);
      }
      throw err;
    }

    const returnUrl = `${portalBaseUrl}/o/${publicToken}`;
    let payment: { id: string; redirectUrl: string };
    try {
      payment = await this.jeko.createPaymentRequest(merchant.credentials, {
        storeId: merchant.storeId,
        amountXof: plan.priceXof,
        reference: id,
        paymentMethod: dto.paymentMethod,
        successUrl: returnUrl,
        errorUrl: returnUrl,
        payerPhone: dto.payerPhone,
      });
    } catch (err) {
      const rejected =
        err instanceof BusinessException && err.errorCode === ErrorCode.MERCHANT_ACCOUNT_REJECTED;
      const refused = rejected || (err instanceof BusinessException && err.context?.refused === true);
      // Refus net : aucun paiement n'existe. Sinon (délai, panne, réponse illisible) le
      // paiement a pu être créé : la commande reste PENDING et expirera d'elle-même.
      // Dans les deux cas la clé est libérée pour qu'un nouvel essai crée une commande neuve.
      await this.prisma.ticketOrder.update({
        where: { id },
        data: {
          idempotencyKey: `${idempotencyKey}:${id}`,
          ...(refused ? { status: TicketOrderStatus.FAILED } : {}),
        },
      });
      if (!refused) {
        this.logger.error({ errorCode: 'TICKET_ORDER_PAYMENT_UNCERTAIN', orderId: id });
      }
      // Clés du tenant refusées : l'acheteur n'a pas à connaître la cause.
      if (rejected) {
        this.logger.warn(`Merchant keys rejected for tenant ${router.tenantId}`);
        throw portalUnavailable();
      }
      throw err;
    }

    const row = await this.prisma.ticketOrder.update({
      where: { id },
      data: { providerPaymentId: payment.id, paymentUrl: payment.redirectUrl },
      select: ORDER_VIEW_SELECT,
    });
    return toView(row);
  }

  async getOrder(orderToken: string): Promise<TicketOrderView> {
    const row = await this.prisma.ticketOrder.findUnique({
      where: { publicToken: orderToken },
      select: ORDER_VIEW_SELECT,
    });
    if (!row) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.TICKET_ORDER_NOT_FOUND,
        'Commande introuvable.',
      );
    }
    if (row.status !== TicketOrderStatus.FULFILLED || !row.voucherId) return toView(row);
    const ticket = await this.prisma.voucher.findFirst({
      where: { id: row.voucherId, tenantId: row.tenantId },
      select: { code: true, password: true },
    });
    return toView(row, ticket);
  }

  private async assertWithinLimits(routerId: string, payerPhone: string | undefined): Promise<void> {
    const now = Date.now();
    const since = now - RATE_WINDOW_MS;
    const open = await this.prisma.ticketOrder.count({
      where: { routerId, status: TicketOrderStatus.PENDING, createdAt: { gte: new Date(since) } },
    });
    let limited = open >= MAX_OPEN_ORDERS_PER_PORTAL;
    if (!limited && payerPhone) {
      for (const [phone, hits] of this.phoneHits) {
        if (hits[hits.length - 1] < since) this.phoneHits.delete(phone);
      }
      const phone = payerPhone.replace(/^\+/, '');
      const hits = (this.phoneHits.get(phone) ?? []).filter((at) => at >= since);
      limited = hits.length >= MAX_ORDERS_PER_PHONE;
      if (!limited) this.phoneHits.set(phone, [...hits, now]);
    }
    if (limited) {
      throw new BusinessException(
        HttpStatus.TOO_MANY_REQUESTS,
        ErrorCode.TICKET_ORDER_RATE_LIMITED,
        'Trop de demandes de paiement. Patientez quelques minutes.',
      );
    }
  }

  /** Livraison possible sans le téléphone du tenant : lien RADIUS actif ou accès distant actif. */
  private async canDeliver(routerId: string, mode: ManagementMode): Promise<boolean> {
    if (this.config.get('RADIUS_ENABLED', { infer: true })) {
      const radius = await this.prisma.routerLinkMember.findFirst({
        where: {
          routerId,
          link: { authMode: RouterLinkAuthMode.RADIUS, status: RouterLinkStatus.ACTIVE },
        },
        select: { linkId: true },
        orderBy: { createdAt: 'asc' },
      });
      // Même règle que la génération : le ticket passe par RADIUS dès qu'un lien existe,
      // et n'est distribuable que si tous les routeurs du lien sont provisionnés.
      if (radius) {
        const pending = await this.prisma.routerLinkMember.count({
          where: { linkId: radius.linkId, radiusReadyAt: null },
        });
        return pending === 0;
      }
    }
    if (mode !== ManagementMode.REMOTE) return false;
    const peer = await this.prisma.remotePeer.findFirst({
      where: { routerId, status: RemotePeerStatus.ACTIVE },
      select: { id: true },
    });
    return peer !== null;
  }

  private async resolvePortal(portalToken: string) {
    const router = await this.prisma.router.findFirst({
      where: { portalToken, deletedAt: null, tenant: { deletedAt: null } },
      select: {
        id: true,
        tenantId: true,
        mode: true,
        identity: true,
        alias: true,
        tenant: { select: { name: true } },
      },
    });
    if (!router) throw portalNotFound();
    return router;
  }

  private findByIdempotencyKey(routerId: string, idempotencyKey: string) {
    return this.prisma.ticketOrder.findUnique({
      where: { routerId_idempotencyKey: { routerId, idempotencyKey } },
      select: ORDER_VIEW_SELECT,
    });
  }

  private replayOrThrow(row: OrderRow, dto: CreateTicketOrderDto): TicketOrderView {
    if (row.planId !== dto.planId || row.paymentMethod !== dto.paymentMethod) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
        'Idempotency-Key déjà utilisée pour une autre commande.',
      );
    }
    return toView(row);
  }
}

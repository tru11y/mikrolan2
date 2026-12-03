import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditAction, MerchantProvider, TicketOrderStatus } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { CryptoService } from '../../common/crypto/crypto.service';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { PrismaService } from '../../prisma/prisma.service';
import { EventLogService } from '../events/event-log.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type { UpsertMerchantAccountDto } from './dto/merchant-account.dto';
import { JekoClient } from './jeko.client';

export interface MerchantCredentials {
  apiKeyId: string;
  apiKey: string;
  webhookSecret: string;
}

/** Ce que le tenant peut relire : aucun secret, seulement de quoi brancher le webhook. */
export interface MerchantAccountView {
  provider: MerchantProvider;
  storeId: string;
  /** Chemin à coller comme URL de webhook du magasin chez le fournisseur. */
  webhookPath: string;
  updatedAt: Date;
}

const VIEW_SELECT = {
  provider: true,
  storeId: true,
  webhookToken: true,
  updatedAt: true,
} as const;

function toView(row: {
  provider: MerchantProvider;
  storeId: string;
  webhookToken: string;
  updatedAt: Date;
}): MerchantAccountView {
  return {
    provider: row.provider,
    storeId: row.storeId,
    webhookPath: `/api/webhooks/${row.provider.toLowerCase()}/${row.webhookToken}`,
    updatedAt: row.updatedAt,
  };
}

@Injectable()
export class MerchantAccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly subscriptions: SubscriptionsService,
    private readonly eventLog: EventLogService,
    private readonly jeko: JekoClient,
  ) {}

  async get(tenantId: string): Promise<MerchantAccountView | null> {
    const row = await this.prisma.merchantAccount.findUnique({
      where: { tenantId },
      select: VIEW_SELECT,
    });
    return row ? toView(row) : null;
  }

  async upsert(
    tenantId: string,
    actorId: string,
    dto: UpsertMerchantAccountDto,
  ): Promise<MerchantAccountView> {
    await this.subscriptions.assertOnlineTicketSales(tenantId);

    const credentials: MerchantCredentials = {
      apiKeyId: dto.apiKeyId,
      apiKey: dto.apiKey,
      webhookSecret: dto.webhookSecret,
    };
    const credEncrypted = this.crypto.encrypt(JSON.stringify(credentials));

    // Le jeton d'URL survit aux rotations de clés : le tenant n'a pas à
    // reconfigurer son webhook chez le fournisseur à chaque changement.
    const row = await this.prisma.merchantAccount.upsert({
      where: { tenantId },
      create: {
        tenantId,
        provider: dto.provider,
        storeId: dto.storeId,
        credEncrypted,
        webhookToken: randomBytes(24).toString('base64url'),
      },
      update: { provider: dto.provider, storeId: dto.storeId, credEncrypted },
      select: { id: true, ...VIEW_SELECT },
    });

    await this.eventLog.success(
      AuditAction.UPDATE,
      'MerchantAccount',
      row.id,
      { provider: dto.provider, storeId: dto.storeId },
      { tenantId, userId: actorId },
    );
    return toView(row);
  }

  /**
   * Suppression physique, à rebours du soft delete habituel : retirer son compte
   * marchand doit effacer les clés, pas les laisser dormir en base.
   */
  async remove(tenantId: string, actorId: string): Promise<void> {
    // Sans les clés, un paiement en cours ne peut plus être confirmé : l'acheteur paierait pour rien.
    const open = await this.prisma.ticketOrder.count({
      where: { tenantId, status: TicketOrderStatus.PENDING, providerPaymentId: { not: null } },
    });
    if (open > 0) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.MERCHANT_ACCOUNT_HAS_PENDING_ORDERS,
        'Des paiements sont en cours. Fermez vos portails et réessayez dans 30 minutes.',
        { pendingOrders: open },
      );
    }
    const { count } = await this.prisma.merchantAccount.deleteMany({ where: { tenantId } });
    if (count === 0) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.MERCHANT_ACCOUNT_NOT_FOUND,
        'Aucun compte marchand configuré.',
      );
    }
    await this.eventLog.success(
      AuditAction.DELETE,
      'MerchantAccount',
      undefined,
      {},
      { tenantId, userId: actorId },
    );
  }

  /** Interroge le fournisseur en lecture seule : lève si les clés n'ouvrent pas le magasin. */
  async verify(tenantId: string): Promise<void> {
    const { storeId, credentials } = await this.loadCredentials(tenantId);
    await this.jeko.verifyStore(credentials, storeId);
  }

  /** Webhook entrant : retrouve le tenant et le secret de signature par le jeton d'URL. */
  async loadByWebhookToken(
    webhookToken: string,
  ): Promise<{ tenantId: string; webhookSecret: string } | null> {
    const row = await this.prisma.merchantAccount.findUnique({
      where: { webhookToken },
      select: { tenantId: true, credEncrypted: true },
    });
    if (!row) return null;
    const { webhookSecret } = JSON.parse(this.crypto.decrypt(row.credEncrypted)) as MerchantCredentials;
    return { tenantId: row.tenantId, webhookSecret };
  }

  /** Usage interne (création de paiement) : jamais exposé par un contrôleur. */
  async loadCredentials(
    tenantId: string,
  ): Promise<{ provider: MerchantProvider; storeId: string; credentials: MerchantCredentials }> {
    const row = await this.prisma.merchantAccount.findUnique({
      where: { tenantId },
      select: { provider: true, storeId: true, credEncrypted: true },
    });
    if (!row) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.MERCHANT_ACCOUNT_NOT_FOUND,
        'Aucun compte marchand configuré.',
      );
    }
    return {
      provider: row.provider,
      storeId: row.storeId,
      credentials: JSON.parse(this.crypto.decrypt(row.credEncrypted)) as MerchantCredentials,
    };
  }
}

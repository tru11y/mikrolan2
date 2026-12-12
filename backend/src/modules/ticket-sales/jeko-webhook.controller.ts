import { Controller, HttpCode, HttpStatus, Logger, Param, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Public } from '../../common/decorators/public.decorator';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { PUBLIC_TOKEN_REGEX } from './dto/ticket-order.dto';
import { JEKO_SIGNATURE_HEADER, verifyJekoSignature } from './jeko-signature';
import { MerchantAccountService } from './merchant-account.service';
import { TicketFulfillmentService } from './ticket-fulfillment.service';

const jekoWebhookSchema = z.object({
  transactionDetails: z.object({ reference: z.string().uuid(), id: z.string().min(1).max(200).optional() }),
});

/**
 * Un webhook par tenant, adressé par un jeton imprévisible et signé avec le
 * secret de son magasin. Une fois la signature valide on répond toujours 2xx :
 * Jèko désactive un webhook après 15 échecs consécutifs.
 */
@Public()
@Controller('webhooks/jeko')
export class JekoWebhookController {
  private readonly logger = new Logger(JekoWebhookController.name);

  constructor(
    private readonly merchants: MerchantAccountService,
    private readonly fulfillment: TicketFulfillmentService,
  ) {}

  @Post(':webhookToken')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async receive(
    @Param('webhookToken') webhookToken: string,
    @Req() req: FastifyRequest,
  ): Promise<{ received: true }> {
    const merchant = PUBLIC_TOKEN_REGEX.test(webhookToken)
      ? await this.merchants.loadByWebhookToken(webhookToken)
      : null;
    const rawBody = (req as FastifyRequest & { rawBody?: string }).rawBody;
    const header = req.headers[JEKO_SIGNATURE_HEADER];
    const signature = Array.isArray(header) ? header[0] : header;
    // Jeton inconnu et signature fausse donnent la même réponse.
    if (
      !merchant ||
      typeof rawBody !== 'string' ||
      !verifyJekoSignature(rawBody, signature, merchant.webhookSecret)
    ) {
      throw new BusinessException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.PAYMENT_SIGNATURE_INVALID,
        'Signature invalide.',
      );
    }

    const parsed = jekoWebhookSchema.safeParse(req.body);
    if (!parsed.success) return { received: true };

    // Vérification hors requête : la réponse ne dépend ni du prestataire ni du routeur.
    // Si elle échoue, le cron de suivi reprend la commande.
    const { reference, id } = parsed.data.transactionDetails;
    void this.fulfillment.checkPaymentByReference(merchant.tenantId, reference, id).catch((err) => {
      this.logger.warn({
        errorCode: 'JEKO_WEBHOOK_CHECK_FAILED',
        orderId: reference,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return { received: true };
  }
}

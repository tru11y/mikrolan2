import { Body, Controller, Get, HttpStatus, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IdempotencyKey } from '../../common/decorators/idempotency-key.decorator';
import { NoEnvelope } from '../../common/decorators/no-envelope.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  PUBLIC_TOKEN_REGEX,
  createTicketOrderSchema,
  type CreateTicketOrderDto,
} from './dto/ticket-order.dto';
import { TicketOrderService } from './ticket-order.service';

/** Un jeton mal formé n'atteint jamais la base : même 404 qu'un jeton inconnu. */
function requireToken(token: string, errorCode: string): string {
  if (!PUBLIC_TOKEN_REGEX.test(token)) {
    throw new BusinessException(HttpStatus.NOT_FOUND, errorCode, 'Introuvable.');
  }
  return token;
}

/**
 * Parcours d'achat du client final : pas de compte, pas de session. Les limites
 * sont larges car tous les clients d'un hotspot sortent par la même adresse IP ;
 * la protection repose sur des jetons de 192 bits et plus.
 *
 * Réponses nues : le script embarqué dans les pages du portail lit les champs
 * à la racine, sans l'enveloppe `{ success, data }` des clients authentifiés.
 */
@Public()
@NoEnvelope()
@Controller('public')
export class PublicPortalController {
  constructor(private readonly orders: TicketOrderService) {}

  @Get('portal/:portalToken')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  getPortal(@Param('portalToken') portalToken: string) {
    return this.orders.getPortal(requireToken(portalToken, ErrorCode.PORTAL_NOT_FOUND));
  }

  @Post('portal/:portalToken/orders')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  createOrder(
    @Param('portalToken') portalToken: string,
    @Body(new ZodValidationPipe(createTicketOrderSchema)) dto: CreateTicketOrderDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
  ) {
    if (!idempotencyKey) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'Idempotency-Key requis.',
      );
    }
    return this.orders.createOrder(
      requireToken(portalToken, ErrorCode.PORTAL_NOT_FOUND),
      dto,
      idempotencyKey,
    );
  }

  // La page d'attente interroge cette route toutes les quelques secondes.
  @Get('orders/:orderToken')
  @Throttle({ default: { limit: 1200, ttl: 60_000 } })
  getOrder(@Param('orderToken') orderToken: string) {
    return this.orders.getOrder(requireToken(orderToken, ErrorCode.TICKET_ORDER_NOT_FOUND));
  }
}

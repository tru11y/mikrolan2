import { Controller, Get, HttpStatus, Param, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import { Public } from '../../common/decorators/public.decorator';
import { BusinessException } from '../../common/exceptions/business.exception';
import { PUBLIC_TOKEN_REGEX } from './dto/ticket-order.dto';
import { messagePage, orderPage, portalCsp, portalPage } from './portal-page';
import { TicketOrderService } from './ticket-order.service';

/**
 * Pages HTML du parcours d'achat (`PORTAL_BASE_URL/p/<jeton>` et `/o/<jeton>`).
 * L'état initial est rendu avec la page pour épargner un aller-retour sur une
 * connexion lente ; la suite passe par l'API publique.
 */
@Public()
@Controller()
export class PortalPageController {
  constructor(private readonly orders: TicketOrderService) {}

  @Get('p/:portalToken')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  portal(@Param('portalToken') token: string, @Res() reply: FastifyReply): Promise<void> {
    return this.render(reply, token, async (nonce) =>
      portalPage(nonce, token, await this.orders.getPortal(token)),
    );
  }

  @Get('o/:orderToken')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  order(@Param('orderToken') token: string, @Res() reply: FastifyReply): Promise<void> {
    return this.render(reply, token, async (nonce) =>
      orderPage(nonce, token, await this.orders.getOrder(token)),
    );
  }

  private async render(
    reply: FastifyReply,
    token: string,
    build: (nonce: string) => Promise<string>,
  ): Promise<void> {
    const nonce = randomBytes(16).toString('base64');
    reply.header('Content-Type', 'text/html; charset=utf-8');
    reply.header('Content-Security-Policy', portalCsp(nonce));
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
    if (!PUBLIC_TOKEN_REGEX.test(token)) {
      reply.status(HttpStatus.NOT_FOUND).send(notFound(nonce));
      return;
    }
    try {
      reply.status(HttpStatus.OK).send(await build(nonce));
    } catch (err) {
      if (err instanceof BusinessException && err.getStatus() === HttpStatus.NOT_FOUND) {
        reply.status(HttpStatus.NOT_FOUND).send(notFound(nonce));
        return;
      }
      throw err;
    }
  }
}

function notFound(nonce: string): string {
  return messagePage(nonce, 'Page introuvable', 'Ce lien n’est plus valable. Adressez-vous au gérant du WiFi.');
}

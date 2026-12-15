import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { createTicketOrderSchema } from './dto/ticket-order.dto';
import { portalCsp, portalPage } from './portal-page';
import { PortalPageController } from './portal-page.controller';

const TOKEN = 'p'.repeat(32);
const PORTAL = { tenantName: 'Open +', routerName: 'rb951', paymentMethods: ['wave'], plans: [] };

function makeReply() {
  const reply = {
    headers: {} as Record<string, string>,
    statusCode: 0,
    body: '',
    header(name: string, value: string) {
      reply.headers[name] = value;
      return reply;
    },
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(body: string) {
      reply.body = body;
      return reply;
    },
  };
  return reply;
}

describe('pages du portail', () => {
  it("n'injecte jamais un nom de tenant comme HTML ou comme fin de script", () => {
    const html = portalPage('n0nce', TOKEN, {
      ...PORTAL,
      tenantName: '</script><img src=x onerror=alert(1)>',
    });

    expect(html).not.toContain('</script><img');
    expect(html).toContain(String.raw`\u003c/script>\u003cimg`);
  });

  it('interdit toute ressource externe et tout script sans nonce', () => {
    const csp = portalCsp('n0nce');

    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-n0nce'");
    expect(csp).not.toContain('unsafe-inline');
    expect(portalPage('n0nce', TOKEN, PORTAL)).not.toMatch(/(src|href)="https?:/);
  });

  it('sert la page avec un nonce propre à chaque réponse', async () => {
    const orders = { getPortal: jest.fn().mockResolvedValue(PORTAL) };
    const controller = new PortalPageController(orders as never);
    const first = makeReply();
    const second = makeReply();

    await controller.portal(TOKEN, first as never);
    await controller.portal(TOKEN, second as never);

    expect(first.statusCode).toBe(HttpStatus.OK);
    expect(first.headers['Cache-Control']).toBe('no-store');
    const nonce = /nonce-([^']+)/.exec(first.headers['Content-Security-Policy'])?.[1];
    expect(first.body).toContain(`<script nonce="${nonce}">`);
    expect(second.headers['Content-Security-Policy']).not.toBe(first.headers['Content-Security-Policy']);
  });

  it('répond 404 en HTML pour un jeton inconnu ou mal formé, sans toucher la base dans le second cas', async () => {
    const orders = {
      getOrder: jest
        .fn()
        .mockRejectedValue(
          new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.TICKET_ORDER_NOT_FOUND, 'x'),
        ),
    };
    const controller = new PortalPageController(orders as never);
    const unknown = makeReply();
    const malformed = makeReply();

    await controller.order('t'.repeat(43), unknown as never);
    await controller.order('../etc', malformed as never);

    expect(unknown.statusCode).toBe(HttpStatus.NOT_FOUND);
    expect(malformed.statusCode).toBe(HttpStatus.NOT_FOUND);
    expect(malformed.body).toContain('Page introuvable');
    expect(orders.getOrder).toHaveBeenCalledTimes(1);
  });
});

describe('createTicketOrderSchema', () => {
  const base = { planId: 'd1a7b2c4-5e6f-4a8b-9c0d-1e2f3a4b5c6d' };

  it.each(['mtn', 'moov'])('exige le numéro pour %s', (paymentMethod) => {
    expect(createTicketOrderSchema.safeParse({ ...base, paymentMethod }).success).toBe(false);
    expect(
      createTicketOrderSchema.safeParse({ ...base, paymentMethod, payerPhone: '2250512345678' })
        .success,
    ).toBe(true);
  });

  it('laisse le numéro facultatif pour les paiements par redirection', () => {
    expect(createTicketOrderSchema.safeParse({ ...base, paymentMethod: 'wave' }).success).toBe(true);
  });
});

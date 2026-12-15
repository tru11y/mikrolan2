import { HttpStatus } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { JekoWebhookController } from './jeko-webhook.controller';

const TOKEN = 'w'.repeat(32);
const SECRET = 'whsec-test';
const ORDER_ID = '3f2b8c1e-9d4a-4f6b-8a2c-1e5d7f9b0c3a';

function request(body: unknown, secret = SECRET) {
  const rawBody = JSON.stringify(body);
  return {
    rawBody,
    body,
    headers: { 'jeko-signature': createHmac('sha256', secret).update(rawBody).digest('hex') },
  } as never;
}

function makeController() {
  const merchants = {
    loadByWebhookToken: jest.fn().mockResolvedValue({ tenantId: 't1', webhookSecret: SECRET }),
  };
  const fulfillment = { checkPaymentByReference: jest.fn().mockResolvedValue(undefined) };
  const controller = new JekoWebhookController(merchants as never, fulfillment as never);
  return { controller, merchants, fulfillment };
}

describe('JekoWebhookController', () => {
  it('déclenche la vérification de la commande dans le tenant du jeton', async () => {
    const { controller, fulfillment } = makeController();

    const res = await controller.receive(
      TOKEN,
      request({
        id: 'tx-1',
        status: 'success',
        transactionDetails: { id: 'pr-1', reference: ORDER_ID },
      }),
    );

    expect(res).toEqual({ received: true });
    expect(fulfillment.checkPaymentByReference).toHaveBeenCalledWith('t1', ORDER_ID, 'pr-1');
  });

  it('refuse une signature faite avec un autre secret', async () => {
    const { controller, fulfillment } = makeController();

    await expect(
      controller.receive(TOKEN, request({ transactionDetails: { reference: ORDER_ID } }, 'autre')),
    ).rejects.toMatchObject({ status: HttpStatus.UNAUTHORIZED });
    expect(fulfillment.checkPaymentByReference).not.toHaveBeenCalled();
  });

  it('répond comme pour une mauvaise signature quand le jeton est inconnu ou mal formé', async () => {
    const { controller, merchants } = makeController();
    merchants.loadByWebhookToken.mockResolvedValue(null);
    const req = request({ transactionDetails: { reference: ORDER_ID } });

    await expect(controller.receive(TOKEN, req)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
    await expect(controller.receive('../x', req)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
    expect(merchants.loadByWebhookToken).toHaveBeenCalledTimes(1);
  });

  it('acquitte un événement signé sans référence exploitable, sans rien traiter', async () => {
    const { controller, fulfillment } = makeController();

    await expect(controller.receive(TOKEN, request({ id: 'tx-1' }))).resolves.toEqual({
      received: true,
    });
    expect(fulfillment.checkPaymentByReference).not.toHaveBeenCalled();
  });

  it('acquitte même si la vérification échoue (le cron reprendra)', async () => {
    const { controller, fulfillment } = makeController();
    fulfillment.checkPaymentByReference.mockRejectedValue(new Error('Jeko down'));

    await expect(
      controller.receive(TOKEN, request({ transactionDetails: { reference: ORDER_ID } })),
    ).resolves.toEqual({ received: true });
  });
});

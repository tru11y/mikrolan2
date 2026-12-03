import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../common/error-codes';
import { JekoClient } from './jeko.client';

const KEYS = { apiKeyId: 'key-id-123', apiKey: 'api-key-secret' };
const REQUEST = {
  storeId: '59ae202a-f583-4a15-970f-9e99bd1e0baa',
  amountXof: 200,
  reference: 'order-1',
  paymentMethod: 'wave' as const,
  successUrl: 'https://pay.example.test/o/tok',
  errorUrl: 'https://pay.example.test/o/tok',
};

const config = { get: jest.fn().mockReturnValue('https://api.jeko.test') };
const fetchMock = jest.fn();

function respond(status: number, body: unknown) {
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

describe('JekoClient', () => {
  const client = new JekoClient(config as never);
  const realFetch = global.fetch;

  beforeAll(() => {
    global.fetch = fetchMock as never;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => fetchMock.mockReset());

  it('envoie le montant en centimes avec les deux en-têtes de clé', async () => {
    respond(200, { id: 'pr-1', redirectUrl: 'https://pay.jeko.africa/pay_request/pr/pr-1' });

    const result = await client.createPaymentRequest(KEYS, REQUEST);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.jeko.test/partner_api/payment_requests');
    expect(init.headers).toMatchObject({ 'X-API-KEY': KEYS.apiKey, 'X-API-KEY-ID': KEYS.apiKeyId });
    expect(JSON.parse(init.body)).toEqual({
      storeId: REQUEST.storeId,
      amountCents: 20_000,
      currency: 'XOF',
      reference: 'order-1',
      paymentDetails: {
        type: 'redirect',
        data: {
          paymentMethod: 'wave',
          successUrl: REQUEST.successUrl,
          errorUrl: REQUEST.errorUrl,
        },
      },
    });
    expect(result).toEqual({ id: 'pr-1', redirectUrl: 'https://pay.jeko.africa/pay_request/pr/pr-1' });
  });

  it("bascule en paiement direct quand le numéro du payeur est fourni", async () => {
    respond(200, { id: 'pr-1', redirectUrl: 'https://pay.jeko.africa/pay_request/pr/pr-1' });

    await client.createPaymentRequest(KEYS, { ...REQUEST, paymentMethod: 'mtn', payerPhone: '2250512345678' });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).paymentDetails.data).toMatchObject({
      paymentMethod: 'mtn',
      forceProviderDirect: true,
      payerPhone: '2250512345678',
    });
  });

  it.each(['javascript:alert(1)', 'http://pay.jeko.africa/x', 'pas-une-url'])(
    "refuse une URL de paiement non HTTPS (%s)",
    async (redirectUrl) => {
      respond(200, { id: 'pr-1', redirectUrl });

      await expect(client.createPaymentRequest(KEYS, REQUEST)).rejects.toMatchObject({
        status: HttpStatus.BAD_GATEWAY,
        errorCode: ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
      });
    },
  );

  it.each([
    [401, { id: 'unauthorized' }],
    [403, { id: 'business_not_enabled_for_api_access' }],
    [404, { id: 'store_not_found' }],
  ])('signale des clés ou un magasin refusés (HTTP %i)', async (status, body) => {
    respond(status, body);

    await expect(client.verifyStore(KEYS, REQUEST.storeId)).rejects.toMatchObject({
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      errorCode: ErrorCode.MERCHANT_ACCOUNT_REJECTED,
    });
  });

  it.each([
    [409, { id: 'payment_request_exists_with_reference' }],
    [400, { id: 'monthly_collection_limit_exceeded' }],
    [500, 'Internal Server Error'],
  ])('traite les autres refus comme une indisponibilité (HTTP %i)', async (status, body) => {
    respond(status, body);

    await expect(client.createPaymentRequest(KEYS, REQUEST)).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      errorCode: ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
    });
  });

  it("lit le statut, le montant et la référence d'un paiement réussi", async () => {
    respond(200, {
      id: 'pr-1',
      reference: 'order-1',
      status: 'success',
      transaction: { amount: { amount: 10_000, currency: 'XOF' }, fees: { amount: 200, currency: 'XOF' } },
    });

    await expect(client.getPaymentRequest(KEYS, 'pr-1')).resolves.toEqual({
      status: 'success',
      amountCents: 10_000,
      reference: 'order-1',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.jeko.test/partner_api/payment_requests/pr-1');
  });

  it('rend un paiement en attente sans exiger de transaction', async () => {
    respond(200, { id: 'pr-1', reference: 'order-1', status: 'pending' });

    await expect(client.getPaymentRequest(KEYS, 'pr-1')).resolves.toEqual({ status: 'pending' });
  });

  it.each([
    ['sans montant', { id: 'pr-1', reference: 'order-1', status: 'success' }],
    ['dans une autre devise', { id: 'pr-1', reference: 'order-1', status: 'success', transaction: { amount: { amount: 100, currency: 'EUR' } } }],
    ["d'un autre paiement", { id: 'pr-2', reference: 'order-1', status: 'pending' }],
  ])('refuse une réponse de statut %s', async (_label, body) => {
    respond(200, body);

    await expect(client.getPaymentRequest(KEYS, 'pr-1')).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
    });
  });

  it('traite une panne réseau comme une indisponibilité', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));

    await expect(client.verifyStore(KEYS, REQUEST.storeId)).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
    });
  });

  it.each([
    ['tableau', [{ id: REQUEST.storeId }]],
    ['objet enveloppant', { stores: [{ id: 'autre' }, { id: REQUEST.storeId }] }],
  ])('vérifie le magasin par une lecture seule de la liste (%s)', async (_label, body) => {
    respond(200, body);

    await client.verifyStore(KEYS, REQUEST.storeId);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.jeko.test/partner_api/stores');
    expect(init.method).toBe('GET');
  });

  it("refuse un magasin absent de la liste du compte", async () => {
    respond(200, [{ id: 'autre' }]);

    await expect(client.verifyStore(KEYS, REQUEST.storeId)).rejects.toMatchObject({
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      errorCode: ErrorCode.MERCHANT_ACCOUNT_REJECTED,
    });
  });
});

import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../../common/error-codes';
import { SaspayClient } from './saspay.client';

const CONFIG: Record<string, unknown> = {
  SASPAY_BASE_URL: 'https://api.saspay.test',
  SASPAY_API_KEY: 'sk_test_123',
};

const mockConfig = {
  get: jest.fn((key: string) => CONFIG[key]),
};

function buildClient() {
  return new SaspayClient(mockConfig as any);
}

const REQ = {
  amount: 5000,
  currency: 'XOF',
  country: 'CI',
  networks: ['WAVE'],
  feeChargeMode: 'DEDUCTED' as const,
  successUrl: 'https://app/ok',
  cancelUrl: 'https://app/ko',
  reference: 'MKL-inv-1',
  idempotencyKey: 'idem-1',
  metadata: { intentId: 'pi-1' },
  customerEmail: 'a@b.c',
  customerName: 'Al',
};

function httpResponse(status: number, body: string): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: jest.fn().mockResolvedValue(body),
  } as unknown as Response;
}

const fetchMock = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.get.mockImplementation((key: string) => CONFIG[key]);
  (global as any).fetch = fetchMock;
});

describe('SaspayClient.createCheckoutSession', () => {
  it('throws SERVICE_UNAVAILABLE when API key is missing (no network call)', async () => {
    mockConfig.get.mockImplementation((key: string) =>
      key === 'SASPAY_API_KEY' ? '' : CONFIG[key],
    );
    const client = buildClient();
    await expect(client.createCheckoutSession(REQ)).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      errorCode: ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts to /checkout-sessions/ with bearer auth and maps the response', async () => {
    fetchMock.mockResolvedValue(
      httpResponse(
        200,
        JSON.stringify({
          success: true,
          data: {
            id: 'sess-1',
            checkout_url: 'https://pay/sess-1',
            expires_at: '2026-01-01T00:00:00.000Z',
          },
        }),
      ),
    );
    const client = buildClient();
    const res = await client.createCheckoutSession(REQ);

    expect(res).toEqual({
      id: 'sess-1',
      checkoutUrl: 'https://pay/sess-1',
      expiresAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.saspay.test/checkout-sessions/');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer sk_test_123');
    expect(JSON.parse(init.body)).toMatchObject({
      amount: 5000,
      fee_charge_mode: 'DEDUCTED',
      reference: 'MKL-inv-1',
    });
  });

  it('returns null expiresAt when the provider omits expires_at', async () => {
    fetchMock.mockResolvedValue(
      httpResponse(
        200,
        JSON.stringify({ data: { id: 'sess-2', checkout_url: 'https://pay/sess-2' } }),
      ),
    );
    const client = buildClient();
    const res = await client.createCheckoutSession(REQ);
    expect(res.expiresAt).toBeNull();
  });

  it('maps a network error (fetch throws) to BAD_GATEWAY', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));
    const client = buildClient();
    await expect(client.createCheckoutSession(REQ)).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      errorCode: ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
    });
  });

  it('maps a non-2xx provider response to BAD_GATEWAY', async () => {
    fetchMock.mockResolvedValue(httpResponse(422, '{"error":"bad"}'));
    const client = buildClient();
    await expect(client.createCheckoutSession(REQ)).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      errorCode: ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
    });
  });

  it('maps a malformed (non-JSON) response body to BAD_GATEWAY', async () => {
    fetchMock.mockResolvedValue(httpResponse(200, 'not json'));
    const client = buildClient();
    await expect(client.createCheckoutSession(REQ)).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      errorCode: ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
    });
  });

  it('maps an incomplete response (missing id/checkout_url) to BAD_GATEWAY', async () => {
    fetchMock.mockResolvedValue(
      httpResponse(200, JSON.stringify({ data: { id: 'sess-3' } })),
    );
    const client = buildClient();
    await expect(client.createCheckoutSession(REQ)).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
      errorCode: ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
    });
  });
});

import { createHmac } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../../common/error-codes';
import { SaspayWebhookController } from './saspay-webhook.controller';
import {
  SASPAY_EVENT_HEADER,
  SASPAY_SIGNATURE_HEADER,
  SASPAY_TIMESTAMP_HEADER,
  hashSaspayEvent,
} from './saspay-signature';

const SECRET = 'whsec_test_abcdefghijklmnop';

const CONFIG: Record<string, unknown> = {
  SASPAY_WEBHOOK_SECRET: SECRET,
};

const mockConfig = {
  get: jest.fn((key: string) => CONFIG[key]),
};

const mockService = {
  handleWebhookEvent: jest.fn(),
};

function buildController() {
  return new SaspayWebhookController(mockConfig as any, mockService as any);
}

function sign(ts: number, body: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
}

function req(opts: {
  rawBody?: unknown;
  sig?: string;
  ts?: string;
  event?: string;
}): any {
  const headers: Record<string, unknown> = {};
  if (opts.sig !== undefined) headers[SASPAY_SIGNATURE_HEADER] = opts.sig;
  if (opts.ts !== undefined) headers[SASPAY_TIMESTAMP_HEADER] = opts.ts;
  if (opts.event !== undefined) headers[SASPAY_EVENT_HEADER] = opts.event;
  return { headers, rawBody: opts.rawBody };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.get.mockImplementation((key: string) => CONFIG[key]);
});

describe('SaspayWebhookController.receive', () => {
  const BODY = JSON.stringify({ event: 'transaction.success', data: { id: 'abc' } });
  const NOW = Math.floor(Date.now() / 1000);

  it('500s (SasPay will retry) when rawBody is missing', async () => {
    const ctrl = buildController();
    await expect(ctrl.receive(req({ sig: 'x', ts: String(NOW) }))).rejects.toMatchObject({
      status: HttpStatus.INTERNAL_SERVER_ERROR,
    });
    expect(mockService.handleWebhookEvent).not.toHaveBeenCalled();
  });

  it('401s on invalid signature and never touches the service', async () => {
    const ctrl = buildController();
    await expect(
      ctrl.receive(req({ rawBody: BODY, sig: 'deadbeef', ts: String(NOW), event: 'transaction.success' })),
    ).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
      errorCode: ErrorCode.PAYMENT_SIGNATURE_INVALID,
    });
    expect(mockService.handleWebhookEvent).not.toHaveBeenCalled();
  });

  it('401s when the signature header is absent', async () => {
    const ctrl = buildController();
    await expect(
      ctrl.receive(req({ rawBody: BODY, ts: String(NOW) })),
    ).rejects.toMatchObject({ status: HttpStatus.UNAUTHORIZED });
    expect(mockService.handleWebhookEvent).not.toHaveBeenCalled();
  });

  it('verifies HMAC then delegates to the service with the event hash', async () => {
    mockService.handleWebhookEvent.mockResolvedValue({ handled: true, reason: 'activated' });
    const ts = String(NOW);
    const sig = sign(NOW, BODY);
    const ctrl = buildController();

    const res = await ctrl.receive(
      req({ rawBody: BODY, sig, ts, event: 'transaction.success' }),
    );

    expect(res).toEqual({ received: true });
    expect(mockService.handleWebhookEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'transaction.success' }),
      hashSaspayEvent(ts, sig),
    );
  });

  it('acks 200 without calling the service when the signed payload is malformed JSON', async () => {
    const bad = 'not-json-but-signed';
    const ts = String(NOW);
    const sig = sign(NOW, bad);
    const ctrl = buildController();

    const res = await ctrl.receive(req({ rawBody: bad, sig, ts }));

    expect(res).toEqual({ received: true });
    expect(mockService.handleWebhookEvent).not.toHaveBeenCalled();
  });

  it('acks 200 without calling the service when the payload fails the schema', async () => {
    const body = JSON.stringify({ notEvent: true });
    const ts = String(NOW);
    const sig = sign(NOW, body);
    const ctrl = buildController();

    const res = await ctrl.receive(req({ rawBody: body, sig, ts }));

    expect(res).toEqual({ received: true });
    expect(mockService.handleWebhookEvent).not.toHaveBeenCalled();
  });
});

import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import type { AppConfig } from '../../config/configuration';

export const JEKO_PAYMENT_METHODS = ['wave', 'orange', 'mtn', 'moov', 'djamo'] as const;
export type JekoPaymentMethod = (typeof JEKO_PAYMENT_METHODS)[number];

export interface JekoApiKeys {
  apiKeyId: string;
  apiKey: string;
}

export interface JekoPaymentRequest {
  storeId: string;
  amountXof: number;
  /** Unique chez Jèko : la réutiliser renvoie 409, même après un échec. */
  reference: string;
  paymentMethod: JekoPaymentMethod;
  successUrl: string;
  errorUrl: string;
  /** Présent = paiement poussé chez l'opérateur (USSD pour MTN/Moov), sans page Jèko. */
  payerPhone?: string;
}

/**
 * Client HTTP de la Partner API Jèko. Sans état : les clés sont celles du
 * tenant et arrivent à chaque appel. Ne journalise jamais ni clé ni en-tête.
 */
@Injectable()
export class JekoClient {
  private readonly logger = new Logger(JekoClient.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  async createPaymentRequest(
    keys: JekoApiKeys,
    req: JekoPaymentRequest,
  ): Promise<{ id: string; redirectUrl: string }> {
    const body = await this.call(keys, 'POST', '/partner_api/payment_requests', {
      storeId: req.storeId,
      amountCents: req.amountXof * 100,
      currency: 'XOF',
      reference: req.reference,
      paymentDetails: {
        type: 'redirect',
        data: {
          paymentMethod: req.paymentMethod,
          successUrl: req.successUrl,
          errorUrl: req.errorUrl,
          ...(req.payerPhone ? { forceProviderDirect: true, payerPhone: req.payerPhone } : {}),
        },
      },
    });

    const { id, redirectUrl } = body as { id?: unknown; redirectUrl?: unknown };
    // L'URL part dans le navigateur de l'acheteur : on n'y renvoie que du HTTPS.
    if (typeof id !== 'string' || typeof redirectUrl !== 'string' || !isHttpsUrl(redirectUrl)) {
      throw providerUnavailable('Réponse incomplète du prestataire.');
    }
    return { id, redirectUrl };
  }

  /** État d'une demande de paiement, lu chez le prestataire avec les clés du tenant. */
  async getPaymentRequest(
    keys: JekoApiKeys,
    paymentRequestId: string,
  ): Promise<
    | { status: 'pending' | 'error' }
    | { status: 'success'; amountCents: number; reference: string }
  > {
    const body = (await this.call(
      keys,
      'GET',
      `/partner_api/payment_requests/${encodeURIComponent(paymentRequestId)}`,
    )) as {
      id?: unknown;
      status?: unknown;
      reference?: unknown;
      transaction?: { amount?: { amount?: unknown; currency?: unknown } } | null;
    };
    const { status, reference } = body;
    if (body.id !== paymentRequestId) throw providerUnavailable('Réponse inattendue du prestataire.');
    if (status === 'pending' || status === 'error') return { status };
    // Un succès sans montant XOF lisible ne vaut pas preuve de paiement.
    const amount = body.transaction?.amount;
    if (
      status !== 'success' ||
      typeof reference !== 'string' ||
      typeof amount?.amount !== 'number' ||
      amount.currency !== 'XOF'
    ) {
      throw providerUnavailable('Réponse inattendue du prestataire.');
    }
    return { status, amountCents: amount.amount, reference };
  }

  /** Lecture seule : confirme que les clés ouvrent bien ce magasin, sans créer de paiement. */
  async verifyStore(keys: JekoApiKeys, storeId: string): Promise<void> {
    const body = await this.call(keys, 'GET', '/partner_api/stores');
    const stores = Array.isArray(body)
      ? body
      : Object.values(body as Record<string, unknown>).find(Array.isArray);
    if (!stores) throw providerUnavailable('Réponse inattendue du prestataire.');
    if (!stores.some((s) => (s as { id?: unknown } | null)?.id === storeId)) {
      throw new BusinessException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        ErrorCode.MERCHANT_ACCOUNT_REJECTED,
        'Le prestataire de paiement refuse les clés ou le magasin enregistrés.',
        { providerError: 'store_not_found' },
      );
    }
  }

  private async call(
    keys: JekoApiKeys,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const baseUrl: string = this.config.get('JEKO_BASE_URL', { infer: true });
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': keys.apiKey,
          'X-API-KEY-ID': keys.apiKeyId,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      this.logger.error(`Jeko ${method} network error: ${(err as Error).message}`);
      throw providerUnavailable('Prestataire de paiement injoignable, réessayez.');
    }

    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }

    if (!res.ok) {
      const errorId = (parsed as { id?: unknown } | undefined)?.id;
      this.logger.warn(
        `Jeko ${method} failed: HTTP ${res.status} ${typeof errorId === 'string' ? errorId : ''}`,
      );
      // Clés refusées, accès API fermé, magasin inconnu : c'est au tenant de corriger.
      if (
        res.status === HttpStatus.UNAUTHORIZED ||
        res.status === HttpStatus.FORBIDDEN ||
        errorId === 'store_not_found'
      ) {
        throw new BusinessException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          ErrorCode.MERCHANT_ACCOUNT_REJECTED,
          'Le prestataire de paiement refuse les clés ou le magasin enregistrés.',
          typeof errorId === 'string' ? { providerError: errorId } : undefined,
        );
      }
      throw providerUnavailable(
        'Demande refusée par le prestataire de paiement.',
        res.status < 500 ? { refused: true } : undefined,
      );
    }
    if (parsed === undefined) throw providerUnavailable('Réponse invalide du prestataire.');
    return parsed;
  }
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** `refused` : le prestataire a répondu non (4xx), aucun paiement n'existe chez lui. */
function providerUnavailable(
  message: string,
  context?: Record<string, unknown>,
): BusinessException {
  return new BusinessException(
    HttpStatus.BAD_GATEWAY,
    ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
    message,
    context,
  );
}

import 'reflect-metadata';
import { SaspayWebhookController } from './saspay-webhook.controller';
import { VouchersController } from '../../vouchers/vouchers.controller';
import { AuthController } from '../../auth/auth.controller';

/**
 * Garde-fous sur le throttling des endpoints publics sensibles.
 * On lit directement les métadonnées posées par @Throttle / @SkipThrottle
 * (clés internes @nestjs/throttler v6) sur les handlers, sans instancier les
 * contrôleurs (dépendances lourdes).
 */
const SKIP = 'THROTTLER:SKIPdefault';
const LIMIT = 'THROTTLER:LIMITdefault';
const TTL = 'THROTTLER:TTLdefault';

function handler(ctor: new (...args: never[]) => object, name: string): object {
  const fn = (ctor.prototype as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`${name} introuvable`);
  return fn as object;
}

describe('Rate-limiting endpoints publics', () => {
  it('webhook SasPay : @SkipThrottle (IP fixe, protégé par HMAC+anti-replay+dédup)', () => {
    const h = handler(SaspayWebhookController, 'receive');
    expect(Reflect.getMetadata(SKIP, h)).toBe(true);
  });

  it('voucher lookupByCode : limite resserrée sous le global (30/min)', () => {
    const h = handler(VouchersController, 'lookup');
    expect(Reflect.getMetadata(LIMIT, h)).toBe(30);
    expect(Reflect.getMetadata(TTL, h)).toBe(60_000);
  });

  it('login : reste strict (<=10/min)', () => {
    const h = handler(AuthController, 'login');
    const limit = Reflect.getMetadata(LIMIT, h) as number;
    expect(limit).toBeLessThanOrEqual(10);
    expect(Reflect.getMetadata(TTL, h)).toBe(60_000);
  });
});

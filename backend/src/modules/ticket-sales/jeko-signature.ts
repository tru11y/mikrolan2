import { createHmac, timingSafeEqual } from 'node:crypto';

export const JEKO_SIGNATURE_HEADER = 'jeko-signature';

/**
 * Signature d'un webhook Jèko : hex(HMAC_SHA256(secret du webhook, corps brut)).
 * Le corps doit être celui reçu, jamais une re-sérialisation.
 */
export function verifyJekoSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'), 'utf8');
  const received = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
